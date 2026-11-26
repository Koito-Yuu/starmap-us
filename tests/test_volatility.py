import unittest

from server.routers.volatility import (
    TERM_LABELS,
    _average_curve,
    _curve,
    _live_maps,
    _prior_value,
    _regime,
    _term_state,
)
from server.data.yahoo import _quote_from_meta


def term_maps(**overrides):
    maps = {key: {} for key, _, _ in TERM_LABELS}
    maps.update(overrides)
    return maps


class VolatilityCurveTests(unittest.TestCase):
    def test_term_days_match_contract(self):
        self.assertEqual(
            [days for _, _, days in TERM_LABELS],
            [9, 30, 93, 184, 366],
        )

    def test_curve_keeps_own_dates_and_drops_stale_values(self):
        curve = _curve(
            "2024-04-10",
            term_maps(
                VIX9D={"2024-04-08": 19.0},
                VIX={"2024-04-10": 20.0},
                VIX3M={"2024-03-01": 22.0},
                VIX1Y={"2024-04-09": 21.0},
            ),
        )

        self.assertEqual(curve[0], {"name": "9 日", "days": 9, "value": 19.0, "as_of": "2024-04-08"})
        self.assertEqual(curve[1], {"name": "30 日", "days": 30, "value": 20.0, "as_of": "2024-04-10"})
        self.assertEqual(curve[2], {"name": "3 个月", "days": 93, "value": None, "as_of": "2024-03-01"})
        self.assertEqual(curve[3], {"name": "6 个月", "days": 184, "value": None, "as_of": None})
        self.assertEqual(curve[4], {"name": "1 年", "days": 366, "value": 21.0, "as_of": "2024-04-09"})

    def test_average_curve_uses_real_observations_and_own_dates(self):
        curve = _average_curve(
            ["2024-01-01", "2024-01-02", "2024-01-03"],
            term_maps(
                VIX9D={"2024-01-02": 20.0},
                VIX={"2023-12-31": 99.0, "2024-01-01": 10.0, "2024-01-03": 14.0},
                VIX3M={"2023-12-31": 22.0},
            ),
        )

        self.assertEqual(curve[0]["value"], 20.0)
        self.assertEqual(curve[0]["as_of"], "2024-01-02")
        self.assertEqual(curve[0]["observations"], 1)
        self.assertEqual(curve[1]["value"], 12.0)
        self.assertEqual(curve[1]["as_of"], "2024-01-03")
        self.assertEqual(curve[1]["observations"], 2)
        self.assertIsNone(curve[2]["value"])
        self.assertIsNone(curve[2]["as_of"])
        self.assertEqual(curve[2]["observations"], 0)

    def test_unknown_term_state_and_neutral_low_volatility_wording(self):
        self.assertEqual(_term_state(None), "unknown")
        self.assertNotEqual(_term_state(None), "flat")
        regime = _regime(11.0, 1.05, "contango")
        self.assertEqual(regime["label"], "低波动")
        self.assertNotIn("自满", regime["note"])


class LiveQuoteMergeTests(unittest.TestCase):
    def test_quote_is_appended_only_when_newer(self):
        maps = {"VIX": {"2026-11-04": 16.61, "2026-11-05": 19.42}}
        live = {
            "VIX": {"date": "2026-11-06", "value": 28.18},
            "VVIX": {"date": "2026-11-06", "value": 134.99},
        }
        merged = _live_maps(maps, live)
        self.assertEqual(merged["VIX"]["2026-11-06"], 28.18)
        self.assertEqual(merged["VIX"]["2026-11-05"], 19.42)

    def test_stale_quote_does_not_overwrite_official_close(self):
        maps = {"VIX": {"2026-11-05": 19.42}}
        merged = _live_maps(maps, {"VIX": {"date": "2026-11-04", "value": 9.0}})
        self.assertEqual(merged["VIX"], {"2026-11-05": 19.42})

    def test_quote_from_same_day_replaces_close(self):
        maps = {"VIX": {"2026-11-05": 19.42}}
        merged = _live_maps(maps, {"VIX": {"date": "2026-11-05", "value": 21.0}})
        self.assertEqual(merged["VIX"]["2026-11-05"], 21.0)

    def test_prior_value_uses_natural_day_window(self):
        values = {"2026-10-05": 20.0, "2026-11-02": 22.0, "2026-11-04": 24.0}
        self.assertEqual(_prior_value(values, "2026-11-04", 30), 20.0)
        self.assertIsNone(_prior_value(values, "2026-11-04", 31))

    def test_yahoo_meta_parsing_uses_et_and_previous_close(self):
        quote = _quote_from_meta(
            {
                "regularMarketPrice": 28.18,
                "chartPreviousClose": 19.42,
                "regularMarketTime": 1793913301,
            },
            "^VIX",
        )
        self.assertEqual(quote["symbol"], "VIX")
        self.assertEqual(quote["value"], 28.18)
        self.assertEqual(quote["previous_close"], 19.42)
        self.assertEqual(quote["date"], "2026-11-05")
        self.assertTrue(quote["delayed"])
        self.assertTrue(quote["as_of_label"].endswith("ET"))


if __name__ == "__main__":
    unittest.main()
