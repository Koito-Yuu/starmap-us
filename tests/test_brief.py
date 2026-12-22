import json
import math
import unittest
from datetime import date, datetime, timedelta
from statistics import mean, stdev
from unittest.mock import AsyncMock, patch

import httpx

from server.app import app
from server.config import MAG7
from server.data import brief, edgar, fred
from server.data.clock import ET


def observations(count=66):
    days = [date(2025, 1, 1) + timedelta(days=i) for i in range(130)]
    return [day.isoformat() for day in days if day.weekday() < 5][:count]


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.days = observations()
        self.today = date.fromisoformat(self.days[-1])

    def series(self, final, flat=False):
        points = [{"d": d, "v": 100 if flat else 100 + i % 4} for i, d in enumerate(self.days)]
        points[-1]["v"] = final
        return points

    def test_overview_labels_funds_and_aligns_completed_sessions(self):
        rows = [{"t": d, "c": 100 + i} for i, d in enumerate(self.days)]
        payload = brief.compare_etfs(
            {
                "SPX": {"symbol": "SPY", "bars": rows},
                "COMP": {"symbol": "QQQ", "bars": rows[:-3] + rows[-2:], "stale": True},
                "DJIA": {},
            },
            datetime.fromisoformat(self.days[-1] + "T15:52:00").replace(tzinfo=ET),
        )
        self.assertEqual(len(payload["trend_dates"]), 60)
        self.assertEqual(payload["trend_dates"][-1], self.days[-2])
        self.assertNotIn(self.days[-3], payload["trend_dates"])
        self.assertEqual(payload["sparklines"]["SPX"], payload["sparklines"]["COMP"])
        self.assertEqual(payload["trend_details"]["COMP"]["symbol"], "QQQ")
        self.assertTrue(payload["trend_details"]["COMP"]["stale"])
        self.assertNotIn("DJIA", payload["sparklines"])

    def test_overview_does_not_compare_disjoint_dates(self):
        rows = [{"t": d, "c": 100} for d in self.days]
        histories = {
            "SPX": {"symbol": "SPY", "bars": rows[:10]},
            "COMP": {"symbol": "QQQ", "bars": rows[-10:]},
        }
        now = datetime.fromisoformat(self.days[-1] + "T16:05:00").replace(tzinfo=ET)
        self.assertEqual(brief.compare_etfs(histories, now), {})
        self.assertEqual(brief.compare_etfs({}, now), {})

    def test_all_six_rules_require_both_direction_and_anomaly(self):
        for rule in brief.RULES:
            with self.subTest(rule=rule.name):
                data = {
                    rule.left: self.series(100 + 40 * rule.direction),
                    rule.right: self.series(100 - rule.direction, flat=True),
                }
                result = brief._comparison(rule, data, set(), self.today)
                self.assertEqual(result["status"], "alert")
                self.assertTrue(result["condition_met"])
                self.assertTrue(result["threshold_met"])
                self.assertEqual(len(result["history"]), 61)
                self.assertEqual(result["start"], self.days[-6])
                self.assertEqual(result["as_of"], self.days[-1])
                data[rule.right][-1]["v"] = 100 + 60 * rule.direction
                self.assertEqual(brief._comparison(rule, data, set(), self.today)["status"], "normal")

    def test_spread_z_excludes_current_and_high_requires_confirmation(self):
        data = {"SPY": self.series(140), "RSP": self.series(100, flat=True)}
        result = brief._comparison(brief.RULES[0], data, set(), self.today)
        baseline = [100 * (b["v"] / a["v"] - 1) for a, b in zip(data["SPY"], data["SPY"][5:-1])]
        latest = (140 / data["SPY"][-6]["v"] - 1) * 100
        self.assertAlmostEqual(result["z"], (latest - mean(baseline)) / stdev(baseline), places=3)
        data["SPY"][-3]["v"] = 150
        result = brief._comparison(brief.RULES[0], data, set(), self.today)
        self.assertTrue(result["threshold_met"])
        self.assertFalse(result["condition_met"])
        self.assertEqual(result["status"], "normal")

    def test_missing_constant_and_stale_are_not_clear_signals(self):
        rule = brief.RULES[1]
        data = {"VIX": self.series(50), "HY": self.series(110)}
        self.assertEqual(brief._comparison(rule, data, {"HY"}, self.today)["status"], "stale")
        later = self.today + timedelta(days=8)
        self.assertEqual(brief._comparison(rule, data, set(), later)["status"], "stale")
        data["VIX"] = self.series(50, flat=True)
        self.assertEqual(brief._comparison(rule, data, set(), self.today)["status"], "insufficient")
        data["HY"].pop()
        result = brief._comparison(rule, data, set(), self.today)
        self.assertEqual(result["as_of"], self.days[-2])
        self.assertIsNone(result["z"])
        self.assertEqual(brief._comparison(rule, {}, set(), self.today)["status"], "insufficient")

    def test_duplicate_dates_bad_values_and_unfinished_bars(self):
        rows = [
            {"t": "2025-05-02", "c": 3},
            {"t": "2025-05-01", "c": math.nan},
            {"t": "bad", "c": 1},
            {"t": "2025-05-02", "c": 4},
            {"t": "2025-05-03", "c": 7},
            {"t": "2025-05-05", "c": 8},
        ]
        self.assertEqual(brief._points(rows, date(2025, 5, 4), etf=True), [{"d": "2025-05-02", "v": 4}])


class PlumbingTests(unittest.TestCase):
    def test_repo_sessions_sum_accepted_only_and_ignore_duplicates(self):
        morning = {
            "auctionStatus": "Results",
            "operationType": "Repo",
            "term": "Overnight",
            "operationMethod": "Full Allotment",
            "operationId": "am",
            "operationDate": "2025-01-03",
            "totalAmtAccepted": 1_000_000_000,
            "totalAmtSubmitted": 3_000_000_000,
        }
        rows = [
            morning,
            morning,
            {**morning, "operationId": "pm", "totalAmtAccepted": 2_000_000},
            {**morning, "operationId": "other", "term": "Term"},
            {**morning, "operationId": "reverse", "operationType": "Reverse Repo"},
            {**morning, "operationId": "test", "operationMethod": "Multiple Price"},
            {**morning, "operationId": "invalid", "totalAmtAccepted": None},
            {**morning, "operationDate": "2025-01-02", "totalAmtAccepted": 0},
        ]
        self.assertEqual(
            brief._repo_days({"repo": {"operations": rows}}),
            [
                {"d": "2025-01-02", "v": 0, "sessions": 1},
                {"d": "2025-01-03", "v": 1.002, "sessions": 2},
            ],
        )

    def test_funding_and_credit_use_exact_dates_and_basis_points(self):
        days = observations(22)
        data = {
            "IORB": [{"d": d, "v": 4.5} for d in days],
            "SOFR": [{"d": d, "v": 4.51 if i % 2 == 0 else 4.5} for i, d in enumerate(days[:-1])],
            "CCC及以下": [{"d": d, "v": 900 + i} for i, d in enumerate(days)],
            "BB": [{"d": d, "v": 250} for d in days[:-1]],
        }
        payload = brief._snapshot(data, set(), date.fromisoformat(days[-1]))
        self.assertEqual(payload["funding"]["value"], 1)
        self.assertEqual(payload["funding"]["as_of"], days[-2])
        self.assertEqual(payload["funding"]["above"], 10)
        self.assertEqual(payload["credit"][-1]["value"], 670)
        self.assertEqual(payload["credit"][-1]["change"], 5)
        self.assertIsNone(payload["credit"][0]["value"])
        self.assertIsNone(payload["liquidity"]["change"])

    def test_events_cross_year_boundary_and_flag_missing_calendars(self):
        today = date(2025, 12, 30)
        schedule = {"meetings": [{"date": "2025-12-29"}, {"date": "2026-01-12"}, {"date": "2026-01-13"}]}
        result = brief._calendar(schedule, {"next_release": today.isoformat()}, today)
        self.assertEqual([e["days"] for e in result["events"]], [0, 13])
        self.assertEqual(len(brief._calendar({}, {}, today)["missing"]), 2)


class BriefIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_partial_source_failure_and_et_cutoff(self):
        async def fred_series(sid, years):
            if sid == "DEXJPUS":
                raise ValueError("offline")
            return [{"d": "2025-05-01", "v": 2.5}, {"d": "2025-05-02", "v": 2.6}]

        bars = [{"t": "2025-05-01", "c": 10}, {"t": "2025-05-02", "c": 11}]
        with (
            patch.object(fred, "series_raw", fred_series),
            patch.object(fred.cache, "enabled", False),
            patch.object(brief.hub, "daily_history", AsyncMock(return_value={"bars": bars})),
            patch.object(brief, "_auctions", AsyncMock(return_value=[])),
            patch.object(brief, "_repo", AsyncMock(return_value=[])),
            patch.object(brief.fomc, "calendar", AsyncMock(return_value={})),
            patch.object(brief.releases, "pce_release", AsyncMock(return_value={})),
            self.assertLogs("server.data.brief", level="WARNING"),
        ):
            pre = await brief._build(datetime(2025, 5, 2, 15, 59, tzinfo=ET))
            post = await brief._build(datetime(2025, 5, 2, 16, tzinfo=ET))
        self.assertIn("USD/JPY", pre["missing"])
        self.assertEqual(pre["sources"]["SPY"]["as_of"], "2025-05-01")
        self.assertEqual(post["sources"]["SPY"]["as_of"], "2025-05-02")
        self.assertEqual(pre["credit"][0]["value"], 250)
        self.assertEqual(post["credit"][0]["value"], 260)
        self.assertEqual(len(post["radar"]), 6)
        json.dumps(post, allow_nan=False)

    async def test_capital_cohort_with_missing_cashflow_components(self):
        facts = {
            "tags": {
                "PaymentsToAcquirePropertyPlantAndEquipment": [
                    ["2023-01-01", "2023-12-31", 50, "2024-02-01"],
                    ["2024-01-01", "2024-12-31", 75, "2025-02-01"],
                ],
                "NetCashProvidedByUsedInOperatingActivities": [
                    ["2023-01-01", "2023-12-31", 80, "2024-02-01"],
                    ["2024-01-01", "2024-12-31", 100, "2025-02-01"],
                ],
                "PaymentsForRepurchaseOfCommonStock": [["2024-01-01", "2024-12-31", 10, "2025-02-01"]],
            }
        }
        with (
            patch.object(edgar.cache, "enabled", False),
            patch.object(edgar, "_companyfacts", AsyncMock(return_value=facts)),
            patch.object(edgar.sec, "cik_for", AsyncMock()) as lookup,
        ):
            payload = await brief.capital()
        lookup.assert_not_awaited()
        self.assertEqual(len(payload["items"]), len(MAG7))
        row = payload["items"][0]
        self.assertEqual((row["capex_yoy"], row["capex_to_ocf"], row["fcf"]), (50, 75, 25))
        self.assertIsNone(row["returned"])
        self.assertIsNone(row["payout"])
        self.assertFalse(brief._capital_row("X", None)["available"])

    async def test_policy_history_endpoint_validates_series_and_window(self):
        points = [{"d": "2014-01-01", "v": 2}, {"d": "2025-05-01", "v": 2.5}]
        with patch.object(fred, "series_raw", AsyncMock(return_value=points)) as load:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:
                res = await client.get("/api/macro/series/SOFR?years=10")
                self.assertEqual(res.json()["points"], points[1:])
                self.assertEqual((await client.get("/api/macro/series/unknown")).status_code, 404)
                self.assertEqual((await client.get("/api/macro/series/SOFR?years=20")).status_code, 422)
        load.assert_awaited_once_with("SOFR", fred.CURVE_WINDOW_YEARS)
