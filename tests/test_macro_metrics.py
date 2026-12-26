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
from server.data import fomc, macro_theory
from server.data.fred import (
    _annualized_3m,
    _annualized_3m_series,
    _annualized_6m,
    _butterfly_2s5s10s,
    _corridor_position_series,
    _cycle_analysis,
    _cycle_phase,
    _curve_snapshot,
    _liquidity_decomposition,
    _liquidity_series,
    _overview_payload,
    _real_policy_series,
    _sample,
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
        self.assertEqual(len(MACRO_OVERVIEW_SERIES), 71)
        self.assertEqual(len(set(MACRO_OVERVIEW_SERIES)), 71)
        for series_id in (
            "DGS1",
            "DGS7",
            "DGS20",
            "DFII5",
            "CCSA",
            "CES0500000003",
            "LNS12300060",
            "INDPRO",
            "BAA10Y",
            "BAMLC0A0CM",
            "BAMLH0A0HYM2",
            "CFNAIMA3",
            "SAHMREALTIME",
            "A191RL1Q225SBEA",
            "WDTGAL",
            "WRBWFRBL",
            "GDPC1",
            "GDPPOT",
            "NROU",
            "JTSJOR",
            "JTSJOL",
            "UNEMPLOY",
            "JTSQUR",
            "CORESTICKM159SFRBATL",
            "CUSR0000SAH1",
            "CUSR0000SACL1E",
            "CUSR0000SASLE",
            "THREEFYTP10",
            "GFDEGDQ188S",
            "FYFSGDA188S",
            "USREC",
        ):
            self.assertTrue(MACRO_SERIES[series_id]["overview"])
        for series_id in (
            "VIXCLS",
            "M2SL",
            "UMCSENT",
            "DTWEXBGS",
            "CFNAI",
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
        self.assertEqual(len(curve), 8)
        by_term = {item["term"]: item for item in curve}
        self.assertIsNone(by_term["1Y"]["value"])
        self.assertIsNone(by_term["5Y"]["value"])
        self.assertIsNone(by_term["5Y"]["as_of"])
        self.assertEqual(by_term["10Y"], {"term": "10Y", "value": 4.0, "as_of": "2024-01-03"})

    def test_butterfly_2s5s10s_and_minmax_sampling_preserve_extremes(self):
        d2 = [{"d": "2024-01-02", "v": 4.2}, {"d": "2024-01-03", "v": 4.3}]
        d5 = [{"d": "2024-01-02", "v": 4.0}, {"d": "2024-01-03", "v": 4.1}]
        d10 = [{"d": "2024-01-02", "v": 4.1}, {"d": "2024-01-03", "v": 4.2}]
        self.assertEqual(
            _butterfly_2s5s10s(d2, d5, d10),
            [{"d": "2024-01-02", "v": -30.0}, {"d": "2024-01-03", "v": -30.0}],
        )
        # Spike in interior must survive min-max downsampling.
        points = [{"d": f"2024-01-{i+1:02d}", "v": 10.0} for i in range(30)]
        points[15]["v"] = 99.0
        sampled = _sample(points, max_points=10)
        self.assertEqual(sampled[0]["d"], points[0]["d"])
        self.assertEqual(sampled[-1]["d"], points[-1]["d"])
        self.assertIn(99.0, [p["v"] for p in sampled])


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
                "GDPPOT": [{"d": "2036-10-01", "v": 29000.0}],
                "NROU": [{"d": "2036-10-01", "v": 4.2}],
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
        # CBO forecast projections (GDPPOT/NROU out to 2036) must never pollute top-level as_of.
        self.assertEqual(payload["as_of"], "2024-05-01")
        self.assertEqual(payload["growth"]["gdp_saar"], 2.3)
        self.assertEqual(payload["growth"]["cfnai_3m"], -0.42)
        self.assertEqual(payload["growth"]["permits_3m_avg"], 200.0)
        self.assertEqual(payload["labor"]["sahm"], 0.61)
        self.assertEqual(payload["labor"]["payroll_1m"], 30.0)
        self.assertEqual(payload["labor"]["payroll_3m_avg"], 10.0)
        self.assertEqual(
            {item["id"] for item in payload["recession_watch"]},
            {"sahm", "cfnai_3m", "indpro_yoy", "curve_10y3m", "hy_oas"},
        )
        self.assertTrue(all(item["evidence_only"] for item in payload["recession_watch"]))
        self.assertIn("cycle", payload)
        self.assertIn("anchors", payload["cycle"])
        self.assertEqual(payload["cycle"]["trail"], [])
        self.assertIn("spreads", payload["credit"])
        self.assertIn("bridge_4w", payload["liquidity"])
        self.assertIn("plumbing", payload["policy"])
        self.assertNotIn("signals", payload)
        self.assertNotIn("gdp", payload["series"])
        self.assertNotIn("hy_oas", payload["credit"])
        self.assertNotIn("real_policy_pce", payload["policy"])

    def test_six_month_annualized_corridor_position_and_liquidity_bridge(self):
        months = [
            {"d": f"2024-{m:02d}-01", "v": 100.0 + m}
            for m in range(1, 8)
        ]
        expected_6m = round(((107.0 / 101.0) ** 2 - 1) * 100, 2)
        self.assertEqual(_annualized_6m(months), expected_6m)

        pos = _corridor_position_series(
            [{"d": "2024-01-03", "v": 5.33}],
            [{"d": "2024-01-03", "v": 5.25}],
            [{"d": "2024-01-03", "v": 5.50}],
        )
        self.assertEqual(pos, [{"d": "2024-01-03", "v": 32.0}])

        start = date(2024, 1, 3)
        dates = [(start + timedelta(weeks=i)).isoformat() for i in range(6)]
        walcl = [{"d": d, "v": 7_000_000 + i * 20_000} for i, d in enumerate(dates)]
        tga = [{"d": d, "v": 600_000 + i * 5_000} for i, d in enumerate(dates)]
        rrp = [{"d": d, "v": 400 - i * 10} for i, d in enumerate(dates)]
        reserves = [{"d": d, "v": 3_500_000} for d in dates]
        net, _ = _liquidity_series(walcl, tga, rrp, reserves)
        decomp = _liquidity_decomposition(walcl, tga, rrp, reserves, net)
        self.assertEqual(len(decomp["bridge_4w"]), 3)
        bridge_sum = round(sum(item["contribution"] for item in decomp["bridge_4w"]), 3)
        self.assertEqual(bridge_sum, round(net[-1]["v"] - net[-5]["v"], 3))
        self.assertEqual(decomp["components"]["reserves_to_assets_pct"], round(3_500_000 / 7_100_000 * 100, 2))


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


class MacroTheoryEngineTests(unittest.TestCase):
    def test_output_gap_intersects_realized_quarters_and_drops_future_cbo_projections(self):
        gdpc1 = [
            {"d": "2024-01-01", "v": 20000.0},
            {"d": "2024-04-01", "v": 20100.0},
            {"d": "2024-07-01", "v": 20200.0},
            {"d": "2024-10-01", "v": 20300.0},
            {"d": "2025-01-01", "v": 20600.0},
        ]
        # CBO GDPPOT extends well into future forecast years.
        gdppot = [
            {"d": "2024-01-01", "v": 20000.0},
            {"d": "2024-04-01", "v": 20050.0},
            {"d": "2024-07-01", "v": 20100.0},
            {"d": "2024-10-01", "v": 20150.0},
            {"d": "2025-01-01", "v": 20200.0},
            {"d": "2030-01-01", "v": 24000.0},
            {"d": "2036-01-01", "v": 29000.0},
        ]
        res = macro_theory.output_gap_analysis(gdpc1, gdppot)
        self.assertEqual(res["as_of"], "2025-01-01")
        expected_gap = round((20600.0 / 20200.0 - 1) * 100, 2)
        self.assertEqual(res["output_gap_pct"], expected_gap)
        self.assertTrue(all(p["d"] <= "2025-01-01" for p in res["series"]["output_gap"]))
        self.assertEqual(res["real_gdp_yoy"], 3.0)
        self.assertEqual(res["potential_gdp_yoy"], 1.0)

    def test_beveridge_and_labor_slack_compute_vu_nairu_gap_and_trail(self):
        dates = [f"2024-{m:02d}-01" for m in range(1, 9)]
        unrate = [{"d": d, "v": 3.8 + i * 0.05} for i, d in enumerate(dates)]
        nrou = [{"d": "2024-01-01", "v": 4.4}, {"d": "2024-04-01", "v": 4.4}, {"d": "2024-07-01", "v": 4.4}, {"d": "2035-01-01", "v": 4.2}]
        jtsjor = [{"d": d, "v": 5.5 - i * 0.1} for i, d in enumerate(dates)]
        jtsjol = [{"d": d, "v": 8400.0 - i * 100} for i, d in enumerate(dates)]
        unemploy = [{"d": d, "v": 6500.0 + i * 100} for i, d in enumerate(dates)]
        jtsqur = [{"d": d, "v": 2.2} for d in dates]
        res = macro_theory.beveridge_and_labor_slack(unrate, nrou, jtsjor, jtsjol, unemploy, jtsqur)
        self.assertEqual(res["nrou"], 4.4)
        self.assertEqual(res["unemployment_gap"], round(4.15 - 4.4, 2))
        self.assertEqual(res["vu_ratio"], round(7700.0 / 7200.0, 3))
        self.assertEqual(res["quits_rate"], 2.2)
        self.assertEqual(len(res["beveridge"]["trail"]), 8)
        self.assertEqual(res["beveridge"]["current"]["date"], "2024-08-01")

    def test_taylor_rules_and_market_pricing_exact_formulas(self):
        months = [f"2024-{m:02d}-01" for m in range(1, 7)]
        fedfunds = [{"d": d, "v": 5.33} for d in months]
        core_pce_yoy = [{"d": d, "v": 2.8} for d in months]
        unrate = [{"d": d, "v": 4.0} for d in months]
        nrou = [{"d": "2024-01-01", "v": 4.4}, {"d": "2024-04-01", "v": 4.4}]
        output_gap = [{"d": "2024-01-01", "v": 1.0}, {"d": "2024-04-01", "v": 1.0}]
        effr = [{"d": "2024-06-28", "v": 5.33}]
        dgs1 = [{"d": "2024-06-28", "v": 4.83}]
        dgs2 = [{"d": "2024-06-28", "v": 4.58}]
        res = macro_theory.taylor_rule_analysis(
            fedfunds, effr, core_pce_yoy, unrate, nrou, output_gap, dgs1, dgs2
        )
        # Balanced rule (r*=1.0): 1.0 + 2.8 + 0.5*(2.8-2.0) + 2.0*(4.4-4.0) = 5.0
        self.assertEqual(res["scenarios"]["1.0"]["balanced"], 5.0)
        # Taylor 1993 (r*=1.0): 1.0 + 2.8 + 0.5*(2.8-2.0) + 0.5*(1.0) = 4.7
        self.assertEqual(res["scenarios"]["1.0"]["taylor_1993"], 4.7)
        # r* sensitivity: 0.5% is 50bp below 1.0%, 1.5% is 50bp above
        self.assertEqual(res["scenarios"]["0.5"]["balanced"], 4.5)
        self.assertEqual(res["scenarios"]["1.5"]["balanced"], 5.5)
        self.assertEqual(res["ex_post_real_rate"], round(5.33 - 2.8, 2))
        self.assertEqual(res["market_pricing"]["spread_1y_effr_bp"], -50.0)
        self.assertEqual(res["market_pricing"]["spread_2y_effr_bp"], -75.0)
        self.assertEqual(res["market_pricing"]["implied_2y_cuts_25bp"], -3.0)

    def test_term_premium_recession_spans_and_framework_synthesis(self):
        dgs10 = [{"d": f"2024-01-{i:02d}", "v": 4.0 + i * 0.01} for i in range(1, 25)]
        tp10 = [{"d": f"2024-01-{i:02d}", "v": 0.2 + i * 0.005} for i in range(1, 25)]
        debt = [{"d": "2024-01-01", "v": 122.3}]
        deficit = [{"d": "2024-01-01", "v": -6.3}]
        tp_res = macro_theory.term_premium_and_fiscal(dgs10, tp10, debt, deficit)
        self.assertEqual(tp_res["expected_path_10y"], round(4.24 - 0.32, 2))
        self.assertEqual(tp_res["fiscal"]["debt_to_gdp"], 122.3)
        self.assertEqual(tp_res["fiscal"]["deficit_to_gdp"], -6.3)

        usrec = [
            {"d": "2020-01-01", "v": 0},
            {"d": "2020-02-01", "v": 1},
            {"d": "2020-03-01", "v": 1},
            {"d": "2020-04-01", "v": 1},
            {"d": "2020-05-01", "v": 0},
        ]
        spans = macro_theory.nber_recession_spans(usrec)
        # Exclusive end aligns with first non-recession month so April is shaded completely.
        self.assertEqual(spans, [{"start": "2020-02-01", "end": "2020-05-01"}])

        fw = macro_theory.macro_framework_synthesis(
            growth={"cfnai_3m": 0.12, "permits_yoy": 4.5, "indpro_yoy": 1.8},
            output_gap={"output_gap_pct": 0.4, "stance_label": "温和高于潜在"},
            inflation={"core_pce_yoy": 2.4, "core_pce_3m_annualized": 2.2},
            infl_struct={"sticky_core_cpi": 3.1, "core_services_yoy": 3.4},
            labor={"unrate": 4.1, "sahm": 0.2, "payroll_3m_avg": 165.0, "claims_4wk": 225000.0},
            labor_slack={"vu_ratio": 1.15, "unemployment_gap": -0.2, "tightness_label": "供需均衡"},
            taylor={"current_rate": 4.33, "stance_label": "偏紧", "stance_gap_bp": 45, "ex_post_real_rate": 1.93, "market_pricing": {"spread_2y_effr_bp": -35}},
            term_premium=tp_res,
            credit={"nfci": -0.35, "spreads": {"hy": {"current_bp": 310}}},
            liquidity={"net_liquidity_change_4w": 25.0},
            curve={"spreads": [{"id": "10y2y", "current": 0.25}, {"id": "10y3m", "current": 0.1}]},
        )
        self.assertEqual(len(fw["pillars"]), 5)
        self.assertEqual([g["stage"] for g in fw["lcl_scorecard"]], ["leading", "coincident", "lagging"])


class FomcAnalysisTests(unittest.TestCase):
    def test_extract_action_parses_hike_cut_and_hold(self):
        cut = fomc._extract_action(
            "The Committee decided to lower the target range for the federal funds rate by 1/2 percentage point to 4-3/4 to 5 percent."
        )
        self.assertEqual(cut["action_kind"], "cut")
        self.assertEqual(cut["delta_bp"], -50)
        self.assertEqual(cut["target_range"], "4.75%–5.00%")

        hike = fomc._extract_action(
            "The Committee decided to raise the target range for the federal funds rate by 1/4 percentage point to 5-1/4 to 5-1/2 percent."
        )
        self.assertEqual(hike["action_kind"], "hike")
        self.assertEqual(hike["delta_bp"], 25)
        self.assertEqual(hike["target_range"], "5.25%–5.50%")

        hold = fomc._extract_action(
            "The Committee decided to maintain the target range for the federal funds rate at 4-1/4 to 4-1/2 percent."
        )
        self.assertEqual(hold["action_kind"], "hold")
        self.assertEqual(hold["delta_bp"], 0)
        self.assertEqual(hold["target_range"], "4.25%–4.50%")

    def test_statement_diff_dimensions_and_lexical_tone(self):
        prev_stmt = (
            "Recent indicators suggest that economic activity has continued to expand at a solid pace. "
            "Job gains have moderated, and the unemployment rate has moved up but remains low. "
            "Inflation has made further progress toward the Committee's 2 percent objective but remains somewhat elevated. "
            "The Committee judges that the risks to achieving its employment and inflation goals are roughly in balance. "
            "The Committee decided to maintain the target range for the federal funds rate at 4-1/4 to 4-1/2 percent."
        )
        curr_stmt = (
            "Recent indicators suggest that economic activity has continued to expand at a solid pace. "
            "Job gains have moderated, and the unemployment rate has moved up but remains low. "
            "Inflation remains elevated and upside risks have increased. "
            "The Committee judges that the risks to achieving its employment and inflation goals are roughly in balance. "
            "The Committee decided to raise the target range for the federal funds rate by 1/4 percentage point to 4-1/2 to 4-3/4 percent."
        )
        diff = fomc._statement_diff(prev_stmt, curr_stmt)
        self.assertGreater(diff["added_words"], 0)
        self.assertGreater(diff["removed_words"], 0)
        self.assertTrue(any(s["op"] == "insert" for s in diff["spans"]))
        self.assertTrue(any(s["op"] == "delete" for s in diff["spans"]))

        dims = {d["id"]: d for d in fomc._policy_dimensions(curr_stmt, prev_stmt)}
        self.assertEqual(len(dims), 5)
        self.assertFalse(dims["growth"]["changed"])
        self.assertTrue(dims["inflation"]["changed"])
        self.assertTrue(dims["guidance"]["changed"])

        tone = fomc._lexical_tone(curr_stmt)
        self.assertIn("remains elevated", tone["hawkish_hits"])
        self.assertIn("upside risks", tone["hawkish_hits"])
        self.assertIn("moderated", tone["dovish_hits"])
        self.assertEqual(tone["net_score"], tone["hawkish_count"] - tone["dovish_count"])


if __name__ == "__main__":
    unittest.main()
