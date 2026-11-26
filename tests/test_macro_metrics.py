import asyncio
import time
import unittest
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import httpx

from server.config import FRED_TTL_BY_FREQ, MACRO_OVERVIEW_SERIES, MACRO_SERIES
from server.data.cache import JsonCache
from server.data.fred import (
    _annualized_3m,
    _annualized_3m_series,
    _cycle_analysis,
    _cycle_phase,
    _curve_snapshot,
    _liquidity_series,
    _overview_payload,
    _real_policy_series,
    _spread_points,
)
from server.data.http import (
    MAX_RETRY_AFTER_SECONDS,
    HttpClient,
    UpstreamError,
    _retry_after_seconds,
)
from server.routers import macro as macro_router


class MacroRegistryTests(unittest.TestCase):
    def test_overview_registry_is_separate_from_on_demand_explorer(self):
        self.assertEqual(len(MACRO_OVERVIEW_SERIES), 30)
        self.assertEqual(len(set(MACRO_OVERVIEW_SERIES)), 30)
        for series_id in (
            "CFNAIMA3",
            "SAHMREALTIME",
            "A191RL1Q225SBEA",
            "WDTGAL",
            "WRBWFRBL",
        ):
            self.assertTrue(MACRO_SERIES[series_id]["overview"])
        for series_id in (
            "VIXCLS",
            "M2SL",
            "UMCSENT",
            "DTWEXBGS",
            "BAA10Y",
            "CFNAI",
            "GDPC1",
            "BAMLH0A0HYM2",
            "WRESBAL",
            "T10Y2Y",
            "T10Y3M",
        ):
            self.assertIn(series_id, MACRO_SERIES)
            self.assertFalse(MACRO_SERIES[series_id]["overview"])
        for series_id, meta in MACRO_SERIES.items():
            self.assertEqual(meta["ttl"], FRED_TTL_BY_FREQ[meta["freq"]])
            self.assertEqual(meta["source"], "FRED")
            self.assertTrue(meta["source_url"].endswith(series_id))


class InflationAndPolicyMetricTests(unittest.TestCase):
    def test_three_month_annualized_uses_exact_three_observation_lag(self):
        points = [
            {"d": "2024-01-01", "v": 100.0},
            {"d": "2024-02-01", "v": 103.0},
            {"d": "2024-03-01", "v": 106.0},
            {"d": "2024-04-01", "v": 109.0},
        ]
        expected = round(((109 / 100) ** 4 - 1) * 100, 2)
        self.assertEqual(_annualized_3m(points), expected)
        self.assertEqual(
            _annualized_3m_series(points),
            [{"d": "2024-04-01", "v": expected}],
        )
        self.assertIsNone(_annualized_3m(points[:3]))
        invalid = [{**point, "v": 0.0} for point in points]
        self.assertIsNone(_annualized_3m(invalid))

    def test_real_policy_aligns_fedfunds_and_core_pce_by_reference_month(self):
        fedfunds = [
            {"d": "2024-01-01", "v": 5.5},
            {"d": "2024-02-01", "v": 5.4},
            {"d": "2024-03-01", "v": 5.3},
        ]
        core_pce_yoy = [
            {"d": "2024-01-01", "v": 3.0},
            {"d": "2024-02-01", "v": 2.5},
            {"d": "2024-04-01", "v": 9.0},
        ]
        self.assertEqual(
            _real_policy_series(fedfunds, core_pce_yoy),
            [
                {"d": "2024-01-01", "v": 2.5},
                {"d": "2024-02-01", "v": 2.9},
            ],
        )


class CurveMetricTests(unittest.TestCase):
    def test_spreads_use_only_common_dates_and_sort_output(self):
        long_points = [
            {"d": "2024-01-03", "v": 4.2},
            {"d": "2024-01-01", "v": 4.0},
            {"d": "2024-01-02", "v": 4.1},
        ]
        short_points = [
            {"d": "2024-01-02", "v": 4.0},
            {"d": "2024-01-03", "v": 4.1},
            {"d": "2024-01-04", "v": 3.0},
        ]
        self.assertEqual(
            _spread_points(long_points, short_points),
            [
                {"d": "2024-01-02", "v": 0.1},
                {"d": "2024-01-03", "v": 0.1},
            ],
        )

    def test_curve_uses_common_date_and_keeps_missing_term_empty(self):
        raw = {
            "DGS3MO": [{"d": "2024-01-03", "v": 5.0}],
            "DGS2": [{"d": "2024-01-03", "v": 4.5}],
            "DGS5": [],
            "DGS10": [{"d": "2024-01-03", "v": 4.0}],
            "DGS30": [{"d": "2024-01-03", "v": 4.2}],
        }
        curve, anchor = _curve_snapshot(raw)
        self.assertEqual(anchor, "2024-01-03")
        self.assertEqual(len(curve), 5)
        self.assertIsNone(curve[2]["value"])
        self.assertIsNone(curve[2]["as_of"])
        self.assertEqual(curve[3], {"term": "10Y", "value": 4.0, "as_of": "2024-01-03"})


class LiquidityMetricTests(unittest.TestCase):
    def test_weekly_liquidity_units_exact_rrp_match_and_no_forward_fill(self):
        walcl = [
            {"d": "2024-01-03", "v": 8_000_000.0},
            {"d": "2024-01-10", "v": 7_950_000.0},
            {"d": "2024-01-17", "v": 7_900_000.0},
        ]
        tga = [
            {"d": "2024-01-03", "v": 700_000.0},
            {"d": "2024-01-10", "v": 675_000.0},
            {"d": "2024-01-17", "v": 650_000.0},
        ]
        rrp = [
            {"d": "2024-01-03", "v": 500.0},
            {"d": "2024-01-11", "v": 450.0},
            {"d": "2024-01-17", "v": 400.0},
        ]
        reserves = [
            {"d": "2024-01-03", "v": 3_500_000.0},
            {"d": "2024-01-10", "v": 3_450_000.0},
            {"d": "2024-01-17", "v": 3_400_000.0},
        ]
        net, reserve_points = _liquidity_series(walcl, tga, rrp, reserves)
        self.assertEqual(
            net,
            [
                {"d": "2024-01-03", "v": 6800.0},
                {"d": "2024-01-17", "v": 6850.0},
            ],
        )
        self.assertEqual(len(reserve_points), 3)
        self.assertEqual(reserve_points[-1], {"d": "2024-01-17", "v": 3400.0})

    def test_four_and_thirteen_week_changes_and_sample_boundaries(self):
        start = date(2024, 1, 3)
        dates = [(start + timedelta(weeks=index)).isoformat() for index in range(14)]
        walcl = [{"d": d, "v": 8_000_000 + index * 10_000} for index, d in enumerate(dates)]
        tga = [{"d": d, "v": 500_000} for d in dates]
        rrp = [{"d": d, "v": 100} for d in dates]
        reserves = [{"d": d, "v": 3_000_000 + index * 1_000} for index, d in enumerate(dates)]
        raw = {series_id: [] for series_id in MACRO_OVERVIEW_SERIES}
        raw.update(
            {
                "WALCL": walcl,
                "WDTGAL": tga,
                "RRPONTSYD": rrp,
                "WRBWFRBL": reserves,
            }
        )
        payload = _overview_payload(raw)
        liquidity = payload["liquidity"]
        self.assertEqual(liquidity["net_liquidity_change_4w"], 40.0)
        self.assertEqual(liquidity["net_liquidity_change_13w"], 130.0)
        self.assertEqual(liquidity["reserves_change_4w"], 4.0)
        self.assertEqual(liquidity["reserves_change_13w"], 13.0)
        self.assertEqual(
            liquidity["sample"]["net_liquidity"],
            {"start": dates[0], "end": dates[-1], "observations": 14},
        )
        self.assertEqual(len(payload["series"]["liquidity"]["net_liquidity"]), 14)


class OfficialSeriesPayloadTests(unittest.TestCase):
    def test_official_growth_sahm_and_derived_labor_series(self):
        raw = {series_id: [] for series_id in MACRO_OVERVIEW_SERIES}
        raw.update(
            {
                "A191RL1Q225SBEA": [{"d": "2024-04-01", "v": 2.3}],
                "CFNAIMA3": [{"d": "2024-05-01", "v": -0.42}],
                "CFNAI": [{"d": "2024-05-01", "v": 99.0}],
                "SAHMREALTIME": [{"d": "2024-05-01", "v": 0.61}],
                "UNRATE": [{"d": "2024-05-01", "v": 4.0}],
                "PERMIT": [
                    {"d": "2024-03-01", "v": 100},
                    {"d": "2024-04-01", "v": 200},
                    {"d": "2024-05-01", "v": 300},
                ],
                "PAYEMS": [
                    {"d": "2024-02-01", "v": 1000},
                    {"d": "2024-03-01", "v": 1010},
                    {"d": "2024-04-01", "v": 1000},
                    {"d": "2024-05-01", "v": 1030},
                ],
            }
        )
        payload = _overview_payload(raw)
        self.assertEqual(payload["growth"]["gdp_saar"], 2.3)
        self.assertEqual(payload["growth"]["cfnai_3m"], -0.42)
        self.assertEqual(payload["growth"]["permits_3m_avg"], 200.0)
        self.assertEqual(payload["labor"]["sahm"], 0.61)
        self.assertEqual(payload["labor"]["payroll_1m"], 30.0)
        self.assertEqual(payload["labor"]["payroll_3m_avg"], 10.0)
        self.assertEqual(
            {item["id"] for item in payload["recession_watch"]},
            {"sahm", "cfnai_3m", "curve_10y3m"},
        )
        self.assertIn("cycle", payload)
        self.assertEqual(payload["cycle"]["trail"], [])
        self.assertNotIn("signals", payload)
        self.assertNotIn("gdp", payload["series"])
        self.assertNotIn("hy_oas", payload["credit"])
        self.assertNotIn("real_policy_pce", payload["policy"])


class CycleQuadrantTests(unittest.TestCase):
    def test_cycle_aligns_common_months_and_keeps_latest_36(self):
        cfnai = [{"d": f"2023-{month:02d}-01", "v": 0.2} for month in range(1, 13)]
        cpi = [{"d": f"2023-{month:02d}-01", "v": 2.5} for month in range(1, 13)]
        cfnai += [{"d": f"2024-{month:02d}-01", "v": -0.1} for month in range(1, 13)]
        cpi += [{"d": f"2024-{month:02d}-01", "v": 1.9} for month in range(1, 13)]
        result = _cycle_analysis(cfnai, cpi, months=36)
        self.assertEqual(len(result["trail"]), 24)
        self.assertEqual(result["current"], {"date": "2024-12-01", "x": -0.1, "y": 1.9})
        self.assertEqual(result["label"], "放缓")
        self.assertEqual(result["thresholds"], {"growth": 0, "inflation": 2})

    def test_cycle_only_uses_shared_months(self):
        cfnai = [
            {"d": "2024-01-01", "v": 0.1},
            {"d": "2024-03-01", "v": 0.3},
        ]
        cpi = [
            {"d": "2024-01-01", "v": 2.4},
            {"d": "2024-02-01", "v": 2.6},
        ]
        result = _cycle_analysis(cfnai, cpi)
        self.assertEqual(
            result["trail"],
            [{"date": "2024-01-01", "x": 0.1, "y": 2.4}],
        )
        self.assertEqual(result["label"], "再通胀")

    def test_cycle_unknown_without_data(self):
        result = _cycle_analysis([], [])
        self.assertEqual(result["phase"], "unknown")
        self.assertEqual(result["label"], "数据不足")
        self.assertEqual(result["trail"], [])
        self.assertIsNone(result["current"])

    def test_cycle_phase_boundaries(self):
        self.assertEqual(_cycle_phase(0.0, 2.0), ("reflation", "再通胀"))
        self.assertEqual(_cycle_phase(-0.01, 1.99), ("slowdown", "放缓"))
        self.assertEqual(_cycle_phase(0.01, 1.99), ("recovery", "复苏"))
        self.assertEqual(_cycle_phase(-0.01, 2.01), ("stagflation", "滞胀"))


class MacroRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_fomc_and_macro_start_concurrently(self):
        macro_started = asyncio.Event()
        release_macro = asyncio.Event()

        async def macro_overview():
            macro_started.set()
            await release_macro.wait()
            return {"policy": {"effective": 4.0}}

        async def briefing():
            self.assertTrue(macro_started.is_set())
            release_macro.set()
            return {"available": True, "upcoming": []}

        with (
            patch.object(macro_router.fred, "macro_overview", new=macro_overview),
            patch.object(macro_router.fomc, "briefing", new=briefing),
        ):
            result = await asyncio.wait_for(macro_router.overview(), timeout=1)
        self.assertEqual(result["fomc"]["policy"], {"effective": 4.0})
        self.assertTrue(result["fomc"]["available"])


class CacheMetadataTests(unittest.IsolatedAsyncioTestCase):
    async def test_get_persists_by_default_and_reports_metadata(self):
        with TemporaryDirectory() as directory:
            cache = JsonCache(Path(directory))

            async def factory():
                return {"value": 1}

            self.assertEqual(await cache.get("macro:test", 60, factory), {"value": 1})
            self.assertEqual(len(list(Path(directory).glob("*.json"))), 1)
            metadata = cache.metadata("macro:test", 60)
            self.assertIsNotNone(metadata["fetched_at"])
            self.assertLessEqual(metadata["fetched_at"], time.time())
            self.assertFalse(metadata["stale"])
            self.assertFalse(metadata["refreshing"])
            self.assertTrue(cache.metadata("macro:test", 0)["stale"])


class _FakeUpstream:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = 0

    async def get(self, *args, **kwargs):
        response = self.responses[self.calls]
        self.calls += 1
        if isinstance(response, Exception):
            raise response
        return response


def _response(status, *, headers=None):
    request = httpx.Request("GET", "https://example.test/data")
    return httpx.Response(status, request=request, headers=headers, content=b"ok")


class HttpRetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_ordinary_4xx_is_not_retried(self):
        client = HttpClient()
        upstream = _FakeUpstream([_response(404)])
        with (
            patch.object(client, "client", AsyncMock(return_value=upstream)),
            patch("server.data.http.asyncio.sleep", new=AsyncMock()) as sleep,
        ):
            with self.assertRaises(UpstreamError):
                await client.get_bytes("https://example.test/data", retries=3)
        self.assertEqual(upstream.calls, 1)
        sleep.assert_not_awaited()

    async def test_retry_after_is_capped_and_5xx_uses_backoff(self):
        client = HttpClient()
        upstream = _FakeUpstream(
            [
                _response(429, headers={"Retry-After": "120"}),
                _response(500),
                _response(200),
            ]
        )
        with (
            patch.object(client, "client", AsyncMock(return_value=upstream)),
            patch("server.data.http.asyncio.sleep", new=AsyncMock()) as sleep,
            patch("server.data.http.random.uniform", return_value=0.2),
        ):
            content = await client.get_bytes("https://example.test/data", retries=2)
        self.assertEqual(content, b"ok")
        self.assertEqual(upstream.calls, 3)
        self.assertEqual(sleep.await_args_list[0].args[0], MAX_RETRY_AFTER_SECONDS)
        self.assertEqual(sleep.await_args_list[1].args[0], 0.2)

    async def test_network_error_is_retried(self):
        request = httpx.Request("GET", "https://example.test/data")
        client = HttpClient()
        upstream = _FakeUpstream([httpx.ConnectError("offline", request=request), _response(200)])
        with (
            patch.object(client, "client", AsyncMock(return_value=upstream)),
            patch("server.data.http.asyncio.sleep", new=AsyncMock()),
            patch("server.data.http.random.uniform", return_value=0.0),
        ):
            self.assertEqual(
                await client.get_bytes("https://example.test/data", retries=1), b"ok"
            )
        self.assertEqual(upstream.calls, 2)

    def test_retry_after_rejects_invalid_values(self):
        self.assertEqual(_retry_after_seconds("120"), MAX_RETRY_AFTER_SECONDS)
        self.assertEqual(_retry_after_seconds("-2"), 0.0)
        self.assertIsNone(_retry_after_seconds("not-a-date"))


if __name__ == "__main__":
    unittest.main()
