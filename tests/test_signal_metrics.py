import asyncio
import unittest
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from server.data.cache import JsonCache
from server.routers import signals as signals_router
from server.routers.signals import (
    _calendar_day_change,
    _credit_bp_points,
    _credit_payload,
    _ratio_from_bars,
)


class CreditMetricsTests(unittest.TestCase):
    def test_bp_conversion_sorts_and_skips_invalid_points(self):
        points = _credit_bp_points(
            [
                {"d": "2024-01-02", "v": 3.456},
                {"d": "2024-01-01", "v": "2.5"},
                {"d": "invalid", "v": 3.0},
                {"d": "2024-01-03", "v": None},
            ]
        )

        self.assertEqual(
            points,
            [
                {"d": "2024-01-01", "v": 250.0},
                {"d": "2024-01-02", "v": 345.6},
            ],
        )

    def test_natural_day_changes_rolling_series_and_partial_missing(self):
        payload = _credit_payload(
            [],
            [
                {"d": "2024-01-10", "v": 3.0},
                {"d": "2024-03-08", "v": 3.5},
                {"d": "2024-04-10", "v": 4.0},
            ],
        )

        self.assertEqual(payload["hy"]["current_bp"], 400.0)
        # 2024-04-10 减 30 天为 03-11，采用之前最近的 03-08。
        self.assertEqual(payload["hy"]["change_30d_bp"], 50.0)
        # 减 90 天为 01-11，采用之前最近的 01-10。
        self.assertEqual(payload["hy"]["change_90d_bp"], 100.0)
        self.assertIsNone(payload["hy"]["percentile"])
        self.assertEqual(
            payload["hy_change_30d_series"],
            [{"d": "2024-04-10", "v": 50.0}],
        )
        self.assertEqual(
            payload["sample"],
            {
                "start": "2024-01-10",
                "end": "2024-04-10",
                "observations": 3,
                "ig_observations": 0,
                "hy_observations": 3,
            },
        )
        self.assertIsNotNone(payload["missing"]["ig"])
        self.assertIsNone(payload["missing"]["hy"])
        self.assertTrue(all(point["ig"] is None for point in payload["series"]))
        self.assertEqual(payload["ig"]["current_bp"], None)

    def test_natural_day_change_rejects_an_overly_old_baseline(self):
        points = _credit_bp_points(
            [
                {"d": "2024-02-01", "v": 3.5},
                {"d": "2024-04-10", "v": 4.0},
            ]
        )

        self.assertIsNone(_calendar_day_change(points, 30))

    def test_percentile_uses_complete_sample_and_weak_less_than_or_equal(self):
        start = date(2023, 1, 1)
        raw = []
        for index in range(300):
            value = 5.0 if index < 48 else 1.0
            if index in (298, 299):
                value = 2.0
            raw.append(
                {"d": (start + timedelta(days=index)).isoformat(), "v": value}
            )

        payload = _credit_payload(raw, [])

        # 全部 300 个样本中 252 个 <= 200bp；不能只取末 252 行或严格小于。
        self.assertEqual(payload["ig"]["percentile"], 84.0)
        self.assertEqual(payload["sample"]["observations"], 300)
        self.assertEqual(payload["ig"]["current_bp"], 200.0)

    def test_hy_ig_decompression_and_ratio_use_common_dates(self):
        payload = _credit_payload(
            [{"d": "2024-01-01", "v": 1.0}, {"d": "2024-01-02", "v": 1.2}],
            [{"d": "2024-01-02", "v": 4.2}, {"d": "2024-01-03", "v": 4.5}],
        )
        self.assertEqual(payload["hy_ig"]["current_bp"], 300.0)
        self.assertEqual(payload["hy_ig"]["as_of"], "2024-01-02")
        self.assertEqual(payload["hy_ig_ratio"], 3.5)


class CloseRatioTests(unittest.TestCase):
    def test_ratio_uses_only_common_date_closes(self):
        left = [
            {"t": "2024-01-01", "o": 1, "h": 100, "l": 1, "c": 10},
            {"t": "2024-01-02", "o": 1, "h": 100, "l": 1, "c": 20},
            {"t": "2024-01-03", "o": 1, "h": 100, "l": 1, "c": 30},
        ]
        right = [
            {"t": "2024-01-02", "o": 2, "h": 2, "l": 2, "c": 10},
            {"t": "2024-01-03", "o": 3, "h": 3, "l": 3, "c": 15},
            {"t": "2024-01-04", "o": 4, "h": 4, "l": 4, "c": 100},
        ]

        points = _ratio_from_bars(left, right)

        self.assertEqual(
            points,
            [
                {"d": "2024-01-02", "v": 2.0},
                {"d": "2024-01-03", "v": 2.0},
            ],
        )
        self.assertTrue(all(set(point) == {"d", "v"} for point in points))


class RiskSampleTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _shared_payload():
        start = date(2023, 1, 1)
        histories = {
            f"TEST{symbol}": [
                {
                    "t": (start + timedelta(days=index)).isoformat(),
                    "c": 100 + symbol * 3 + index + ((index * (symbol + 1)) % 7) * 0.1,
                }
                for index in range(280)
            ]
            for symbol in range(6)
        }
        return {
            "as_of": "2024-01-01T00:00:00",
            "histories": histories,
            "universe_source": "offline-test",
        }

    async def test_breadth_and_correlation_have_independent_response_contracts(self):
        shared = self._shared_payload()
        with patch.object(
            signals_router, "_risk_histories", new=AsyncMock(return_value=shared)
        ) as risk_histories:
            breadth = await signals_router._breadth_build()
            correlation = await signals_router._correlation_build()

        self.assertEqual(risk_histories.await_count, 2)
        self.assertEqual(
            set(breadth),
            {"available", "as_of", "breadth_trend", "sample", "window", "note"},
        )
        self.assertTrue(breadth["available"])
        self.assertEqual(breadth["window"], 200)
        self.assertEqual(breadth["sample"], 6)
        self.assertEqual(breadth["as_of"], shared["as_of"])
        for series in breadth["breadth_trend"]["series"]:
            self.assertEqual(
                len(series["sample_counts"]), len(breadth["breadth_trend"]["dates"])
            )

        self.assertTrue(correlation["available"])
        self.assertEqual(correlation["window"], 21)
        self.assertEqual(correlation["sample"], 6)
        self.assertLessEqual(correlation["max"], 1.0)
        self.assertGreaterEqual(correlation["min"], -1.0)
        self.assertNotIn("breadth_trend", correlation)
        self.assertNotIn("宽度走势", correlation["note"])

    def test_correlation_series_averages_unique_pairs_within_unit_bounds(self):
        start = date(2024, 1, 1)
        # Perfectly correlated stocks must average exactly 1.0, never 2.0.
        base = [100 * (1.01 ** (i % 5) * (0.995 ** (i % 3))) for i in range(60)]
        histories = {
            f"SYM{k}": [
                {"t": (start + timedelta(days=i)).isoformat(), "c": round(v * (k + 1), 4)}
                for i, v in enumerate(base)
            ]
            for k in range(6)
        }
        result = signals_router._correlation_series(histories, window=21, limit=40)
        self.assertTrue(result["available"])
        self.assertAlmostEqual(result["current"], 1.0, places=4)
        self.assertAlmostEqual(result["max"], 1.0, places=4)

    async def test_shared_history_helper_deduplicates_concurrent_disk_cache_reads(self):
        shared = self._shared_payload()
        builder = AsyncMock(return_value=shared)
        with TemporaryDirectory() as directory:
            disk_cache = JsonCache(Path(directory), enabled=True)
            with (
                patch.object(signals_router, "cache", disk_cache),
                patch.object(signals_router, "_risk_histories_build", builder),
            ):
                first, second = await asyncio.gather(
                    signals_router._risk_histories(), signals_router._risk_histories()
                )

            self.assertEqual(builder.await_count, 1)
            self.assertEqual(first, shared)
            self.assertEqual(second, shared)
            files = list(Path(directory).glob("*.json"))
            self.assertEqual(len(files), 1)
            self.assertTrue(files[0].name.startswith("signals_risk-histories_v2_"))

    def test_breadth_trend_skips_ragged_trailing_dates_below_quorum(self):
        start = date(2024, 1, 1)
        histories = {}
        for idx in range(10):
            bars = [
                {"t": (start + timedelta(days=d)).isoformat(), "c": 100.0 + d * 0.2 - (idx % 2) * 0.5}
                for d in range(230)
            ]
            # Only 1 out of 10 stocks reports a ragged extra trading day at the tail.
            if idx == 0:
                bars.append({"t": (start + timedelta(days=230)).isoformat(), "c": 220.0})
            histories[f"STK{idx}"] = bars

        trend = signals_router._breadth_trend(histories, short=50, long=200, limit=200)
        last_expected = (start + timedelta(days=229)).isoformat()
        ragged_day = (start + timedelta(days=230)).isoformat()
        self.assertEqual(trend["dates"][-1], last_expected)
        self.assertNotIn(ragged_day, trend["dates"])
        for series in trend["series"]:
            non_null_counts = [
                c for v, c in zip(series["values"], series["sample_counts"]) if v is not None
            ]
            self.assertTrue(non_null_counts)
            self.assertTrue(all(c >= 6 for c in non_null_counts))


if __name__ == "__main__":
    unittest.main()
