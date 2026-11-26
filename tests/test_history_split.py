import unittest

from server.data.hub import (
    _has_latest_split_gap,
    _matching_split_ratio,
    _repair_bars_with_quote,
    _scale_split_history,
)


def _bars():
    return [
        {"t": "2026-11-03", "o": 280.0, "h": 282.0, "l": 277.0, "c": 278.33, "a": 278.33},
        {"t": "2026-11-04", "o": 276.6, "h": 278.0, "l": 270.0, "c": 272.86, "a": 272.86},
        {"t": "2026-11-05", "o": 66.7, "h": 66.8, "l": 63.2, "c": 64.68, "a": 64.68},
    ]


class SplitRepairTests(unittest.TestCase):
    def test_forward_split_is_scaled_before_latest_bar(self):
        repaired, ratio = _repair_bars_with_quote(
            _bars(),
            {"updated_at": "2026-11-05 11:40:40", "prev_close": 68.22},
        )
        self.assertAlmostEqual(ratio, 0.25, places=4)
        self.assertAlmostEqual(repaired[0]["c"], 69.5825, places=3)
        self.assertAlmostEqual(repaired[1]["c"], 68.215, places=3)
        self.assertEqual(repaired[2]["c"], 64.68)

    def test_reverse_split_ratio_is_recognized(self):
        self.assertAlmostEqual(_matching_split_ratio(10.0, 40.0), 4.0, places=6)
        self.assertAlmostEqual(_matching_split_ratio(272.86, 68.22), 0.25, places=4)

    def test_genuine_crash_is_not_mistaken_for_split(self):
        bars = [
            {"t": "2026-11-04", "c": 100.0},
            {"t": "2026-11-05", "c": 45.0},
        ]
        self.assertTrue(_has_latest_split_gap(bars))
        repaired, ratio = _repair_bars_with_quote(
            bars, {"updated_at": "2026-11-05 11:00:00", "prev_close": 100.0}
        )
        self.assertIsNone(ratio)
        self.assertEqual(repaired, bars)

    def test_quote_from_another_day_is_ignored(self):
        repaired, ratio = _repair_bars_with_quote(
            _bars(),
            {"updated_at": "2026-11-04 16:00:00", "prev_close": 68.22},
        )
        self.assertIsNone(ratio)
        self.assertEqual(repaired, _bars())

    def test_scale_does_not_mutate_input(self):
        bars = _bars()
        scaled = _scale_split_history(bars, 0.25)
        self.assertEqual(bars[0]["c"], 278.33)
        self.assertAlmostEqual(scaled[0]["c"], 69.5825, places=3)

    def test_small_daily_move_is_not_a_split_gap(self):
        bars = [{"t": "2026-11-04", "c": 100.0}, {"t": "2026-11-05", "c": 82.0}]
        self.assertFalse(_has_latest_split_gap(bars))


if __name__ == "__main__":
    unittest.main()
