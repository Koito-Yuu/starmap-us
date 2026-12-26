"""Cross-market data contracts. No network or system-wide cache writes."""
import json
import math
import unittest
from datetime import date, datetime, timedelta
from statistics import stdev
from unittest.mock import AsyncMock, patch

from server.data import brief, edgar, hub, research
from server.data.clock import ET


def series(values):
    day = date(2025, 1, 2)
    points = []
    for v in values:
        while day.weekday() >= 5:
            day += timedelta(days=1)
        points.append({"d": day.isoformat(), "v": v})
        day += timedelta(days=1)
    return points


def compounded(returns):
    prices = [100]
    for change in returns:
        prices.append(prices[-1] * (1 + change / 100))
    return series(prices)


class MarketTests(unittest.TestCase):
    def test_single_panel_and_common_panel_have_distinct_clocks(self):
        prices = series([100 + i % 5 for i in range(130)])
        other = [{"d": p["d"], "v": p["v"] * 2} for p in prices[:-1] if p != prices[-8]]
        flat = series([100] * 130)
        data = {"SPY": prices, "TLT": other, "USD/JPY": flat, "GLD": prices}
        today = date.fromisoformat(prices[-1]["d"])
        m = research.markets(data, {"GLD"}, today)
        self.assertEqual(len(m["assets"]), 5)
        self.assertEqual(m["assets"][0]["as_of"], prices[-1]["d"])
        self.assertEqual(m["dates"][-1], other[-1]["d"])
        self.assertEqual(len(m["dates"]), 121)
        self.assertNotIn(prices[-8]["d"], m["dates"])
        self.assertEqual(set(m["values"]), {"SPY", "TLT", "USD/JPY"})
        self.assertEqual(set(m["windows"]), {"20", "60", "120"})
        for w, item in m["windows"].items():
            self.assertEqual(item["start"], m["dates"][-int(w) - 1])
            self.assertEqual(item["corr"]["SPY"]["TLT"], 1)
            self.assertEqual(item["corr"]["TLT"]["SPY"], 1)
            self.assertIsNone(item["corr"]["SPY"]["USD/JPY"])
            self.assertIsNone(item["corr"]["USD/JPY"]["USD/JPY"])
        json.dumps(m, allow_nan=False)

    def test_risk_uses_running_peak_and_sample_volatility(self):
        stats = research._risk([100, 120, 90, 108])
        self.assertEqual(stats["drawdown"], -25)
        self.assertEqual(stats["return"], 8)
        self.assertAlmostEqual(stats["volatility"], stdev([20, -25, 20]) * math.sqrt(252), places=4)

    def test_short_gapped_and_expired_data_are_not_imputed(self):
        points = series(range(100, 200))
        today = date.fromisoformat(points[-1]["d"])
        subset = points[:-40] + points[-17:]
        for daily in [[], points[-20:], points[:-10], subset]:
            with self.subTest(length=len(daily)):
                m = research.markets({"SPY": daily}, set(), today)
                self.assertEqual(m["windows"], {})
        m = research.markets({"SPY": subset}, set(), today)
        self.assertEqual(len(m["assets"][0]["points"]), 17)

    def test_no_current_or_future_leak_into_prior_scores(self):
        spy = series([100 + i % 3 for i in range(124)] + [140])
        data = {"SPY": spy, "RSP": series([100] * 125)}
        today = date.fromisoformat(spy[-1]["d"])
        result = brief._comparison(brief.RULES[0], data, set(), today)
        self.assertEqual(result["scores"][-1]["v"], result["z"])
        self.assertEqual(result["evaluated"], 60)
        self.assertEqual([row["count"] for row in result["sensitivity"]], [1, 1, 1])
        spy[-1]["v"] = 92
        updated = brief._comparison(brief.RULES[0], data, set(), today)
        self.assertEqual(updated["scores"][:-1], result["scores"][:-1])
        self.assertEqual(updated["mean"], result["mean"])
        self.assertEqual(updated["sigma"], result["sigma"])
        self.assertTrue(all(not row["count"] for row in updated["sensitivity"]))

    def test_liquidity_components_reconcile_on_the_same_wednesdays(self):
        weds = [(date(2025, 1, 1) + timedelta(weeks=i)).isoformat() for i in range(6)]
        data = {
            "WALCL": [{"d": d, "v": 90000 + i * 3000} for i, d in enumerate(weds)],
            "WDTGAL": [{"d": d, "v": 8000 + i * 1000} for i, d in enumerate(weds)],
            "RRPONTSYD": [{"d": d, "v": 8 - i} for i, d in enumerate(weds) if i != 2],
        }
        net = brief._snapshot(data, set(), date.fromisoformat(weds[-1]))["liquidity"]
        self.assertEqual(net["start"], weds[0])
        contributions = [item["contribution"] for item in net["bridge"]]
        self.assertEqual(contributions, [15, -5, 5])
        self.assertEqual(sum(contributions), net["change"])


class AttributionTests(unittest.TestCase):
    def setUp(self):
        r = [math.sin(i) for i in range(130)]
        v = [i % 3 - 1 for i in range(130)]
        c = [i % 5 - 2 for i in range(130)]
        level = [2.0]
        for change in r:
            level.append(level[-1] + change / 100)
        y = [.1 + .02 * a + .3 * b - .05 * d for a, b, d in zip(r, v, c)]
        y[-1] += .5
        self.data = {
            "DTWEXBGS": compounded(y), "DFII10": series(level),
            "VIX": compounded(v), "CPER": compounded(c),
        }
        self.today = date.fromisoformat(self.data["DFII10"][-1]["d"])

    def test_out_of_sample_residual_and_contributions_reconcile(self):
        model = research.dollar_model(self.data, set(), self.today)
        self.assertEqual(set(model["windows"]), {"60", "120"})
        for item in model["windows"].values():
            self.assertEqual(item["train_end"], self.data["CPER"][-2]["d"])
            self.assertEqual(item["contributions"]["constant"], .1)
            self.assertEqual(item["residual"], .5)
            self.assertAlmostEqual(sum(item["contributions"].values()) + item["residual"], item["actual"], places=5)
            self.assertEqual(item["r2"], 1)
            self.assertEqual(item["adj_r2"], 1)
            self.assertIsNone(item["residual_scale"])
            self.assertIsNone(item["studentized_residual"])
            self.assertGreaterEqual(item["leverage"], 0)
            self.assertIn("DFII10", item["t_stats"])
            self.assertIn("DFII10", item["betas"])
        json.dumps(model, allow_nan=False)

    def test_noisy_ols_reports_finite_t_stats_and_studentized_residual(self):
        noisy = {
            **self.data,
            "DTWEXBGS": compounded([
                0.1 + 0.02 * math.sin(i) + 0.3 * (i % 3 - 1) - 0.05 * (i % 5 - 2) + ((i % 7) - 3) * 0.04
                for i in range(130)
            ]),
        }
        model = research.dollar_model(noisy, set(), self.today)
        w60 = model["windows"]["60"]
        self.assertLess(w60["adj_r2"], w60["r2"])
        self.assertIsNotNone(w60["studentized_residual"])
        self.assertLess(abs(w60["studentized_residual"]), abs(w60["residual_scale"]))
        self.assertIsNotNone(w60["t_stats"]["VIX"])
        json.dumps(model, allow_nan=False)

    def test_stale_missing_collinear_and_constant_data_suspend_model(self):
        self.assertEqual(research.dollar_model(self.data, {"CPER"}, self.today)["windows"], {})
        for key, replacement in [("VIX", []), ("CPER", self.data["VIX"]), ("DTWEXBGS", series([1] * 131))]:
            model = research.dollar_model({**self.data, key: replacement}, set(), self.today)
            self.assertEqual(model["windows"], {})


class SourceTests(unittest.IsolatedAsyncioTestCase):
    def test_closing_cutoff_survives_cached_intraday_bars_and_dst(self):
        for month in [1, 7]:
            before = datetime(2025, month, 8, 15, 59, tzinfo=ET)
            day = before.date()
            self.assertEqual(hub._history_ttl(before), 300)
            self.assertEqual(hub._history_ttl(before + timedelta(minutes=2)), 60)
            history = {"bars": [{"t": day.isoformat(), "c": 100}], "fetched_at": before.timestamp()}
            self.assertEqual(brief._closed_bars(history, day), [])
            history["fetched_at"] += 120
            self.assertEqual(brief._closed_bars(history, day)[0]["v"], 100)

    def test_auction_calendar_uses_bid_deadlines_and_cusip(self):
        row = {
            "cusip": "ZZ", "securityTerm": "4-Week", "issueDate": "2026-01-08",
            "competitiveAuctionCloseDate": "2025-12-31T00:00:00", "competitiveAuctionCloseTime": "11:30 AM",
        }
        events = brief._auction_events([row, {}, row, {**row, "cusip": "YY"}, {**row, "cusip": "AA",
                                        "competitiveAuctionCloseDate": "2026-01-14"}])
        result = brief._calendar({}, {}, date(2025, 12, 31), events)
        self.assertEqual(len(result["events"]), 2)
        self.assertEqual(result["events"][0]["days"], 0)
        self.assertEqual(result["events"][1]["time"], "11:30 AM")

    async def test_quarterly_trailing_cash_flow_does_not_create_fiscal_year(self):
        def tag(values):
            return {"units": {"USD": [
                {"start": "2023-01-01", "end": "2023-12-31", "form": "10-K", "val": values[0]},
                {"start": "2024-01-01", "end": "2024-12-31", "form": "10-K/A", "val": values[1]},
                {"start": "2024-10-01", "end": "2025-09-30", "form": "10-Q", "val": values[2]},
            ]}}
        facts = edgar._compact_facts({"facts": {"us-gaap": {
            "PaymentsToAcquirePropertyPlantAndEquipment": tag([30, 60, 120]),
            "NetCashProvidedByUsedInOperatingActivities": tag([80, 100, 250]),
            "PaymentsForRepurchaseOfCommonStock": tag([12, 25, 50]),
            "PaymentsOfDividends": tag([20, 20, 40]),
        }}})
        with (
            patch.object(edgar.cache, "enabled", False),
            patch.object(edgar, "_companyfacts", AsyncMock(return_value=facts)),
        ):
            item = brief._capital_row("AMZN", await edgar.latest_fcf("AMZN"))
        self.assertEqual(item["date"], "2024-12-31")
        self.assertEqual(item["capex_yoy"], 100)
        self.assertEqual(len(item["history"]), 2)
        self.assertEqual(item["cash_after_returns"], -5)
