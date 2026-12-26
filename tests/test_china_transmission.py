import unittest

from server.data.china import (
    _average_monthly,
    _merge_incomplete,
    _monthly_returns,
    _policy_mid,
    _policy_phases,
    _policy_steps,
    _post_decision,
    _sample_aligned,
    _segment_returns,
)


STEPS = [
    {"d": "2014-01-01", "v": 0.25},
    {"d": "2015-12-17", "v": 0.5},
    {"d": "2016-12-15", "v": 0.75},
    {"d": "2019-08-01", "v": 0.5},
    {"d": "2020-03-16", "v": 0.25},
    {"d": "2022-03-17", "v": 0.5},
    {"d": "2023-07-27", "v": 5.5},
    {"d": "2024-09-19", "v": 4.0},
    {"d": "2026-09-18", "v": 4.25},
]


class PolicyStepTests(unittest.TestCase):
    def test_steps_keep_only_changes_and_start(self):
        points = [
            {"d": "2013-12-31", "v": 0.25},
            {"d": "2014-01-02", "v": 0.25},
            {"d": "2015-12-17", "v": 0.5},
            {"d": "2015-12-18", "v": 0.5},
            {"d": "2016-12-15", "v": 0.75},
        ]
        self.assertEqual(
            _policy_steps(points),
            [
                {"d": "2014-01-01", "v": 0.25},
                {"d": "2015-12-17", "v": 0.5},
                {"d": "2016-12-15", "v": 0.75},
            ],
        )

    def test_mid_rate_aligns_by_date(self):
        upper = [{"d": "2026-11-05", "v": 4.0}]
        lower = [{"d": "2026-11-05", "v": 3.75}, {"d": "2026-11-06", "v": 3.5}]
        self.assertEqual(_policy_mid(upper, lower), [{"d": "2026-11-05", "v": 3.875}])

    def test_incomplete_series_is_stitched_to_published_path(self):
        steps = [
            {"d": "2016-09-27", "v": 0.25},
            {"d": "2024-09-19", "v": 5.0},
            {"d": "2025-09-18", "v": 4.25},
        ]
        merged = _merge_incomplete(steps)
        self.assertEqual(merged[0], {"d": "2014-01-01", "v": 0.25})
        self.assertEqual(merged[1], {"d": "2015-12-17", "v": 0.5})
        self.assertEqual(merged[-3], {"d": "2023-07-27", "v": 5.5})
        self.assertEqual(merged[-2], {"d": "2024-09-19", "v": 5.0})
        self.assertEqual(merged[-1], {"d": "2025-09-18", "v": 4.25})

    def test_complete_series_is_untouched(self):
        steps = [
            {"d": "2014-01-01", "v": 0.25},
            {"d": "2015-12-17", "v": 0.5},
        ]
        self.assertEqual(_merge_incomplete(steps), steps)

    def test_series_without_reliable_tail_uses_full_path(self):
        steps = [{"d": "2020-03-16", "v": 0.25}]
        merged = _merge_incomplete(steps)
        self.assertEqual(merged[0], {"d": "2014-01-01", "v": 0.25})
        self.assertEqual(merged[-1], {"d": "2023-07-27", "v": 5.5})


class PolicyPhaseTests(unittest.TestCase):
    def setUp(self):
        self.phases = _policy_phases(STEPS, "2026-11-25")

    def test_phases_merge_same_direction(self):
        kinds = [phase["kind"] for phase in self.phases]
        self.assertEqual(
            kinds,
            ["up", "down", "zero", "up", "down", "up"],
        )
        self.assertEqual(self.phases[0]["start"], "2015-12-17")
        self.assertEqual(self.phases[0]["end"], "2016-12-15")

    def test_zero_rate_platform_is_inserted(self):
        zero = next(phase for phase in self.phases if phase["kind"] == "zero")
        self.assertEqual(zero["start"], "2020-03-16")
        self.assertEqual(zero["end"], "2022-03-17")
        self.assertEqual(zero["label"], "零利率 QE")

    def test_ongoing_phase_extends_to_latest(self):
        current = self.phases[-1]
        self.assertEqual(current["kind"], "up")
        self.assertEqual(current["end"], "2026-11-25")
        self.assertTrue(current.get("ongoing"))
        self.assertEqual(current["label"], "加息③")

    def test_ranges_are_compact(self):
        self.assertEqual(self.phases[0]["range"], "15.12-16.12")


class ReturnTests(unittest.TestCase):
    def test_monthly_returns_use_month_end(self):
        points = [
            {"d": "2026-01-30", "c": 100.0},
            {"d": "2026-02-27", "c": 110.0},
            {"d": "2026-03-31", "c": 99.0},
        ]
        self.assertAlmostEqual(_monthly_returns(points)["2026-02"], 10.0, places=4)
        self.assertAlmostEqual(_monthly_returns(points)["2026-03"], -10.0, places=4)

    def test_average_monthly_uses_phase_months(self):
        monthly = {
            "sh": {"2026-02": 10.0, "2026-03": -10.0, "2026-04": 5.0},
            "cyb": {"2026-02": 20.0, "2026-03": -20.0, "2026-04": 9.0},
        }
        phases = [{"kind": "up", "start": "2026-02-10", "end": "2026-03-20"}]
        result = _average_monthly(monthly, phases, "up")
        self.assertEqual(result, {"sh": 0.0, "cyb": 0.0})

    def test_post_decision_counts_trading_days(self):
        points = [{"d": f"2026-01-{index + 1:02d}", "c": 100.0 + index} for index in range(12)]
        result = _post_decision({"sh": points}, [{"d": "2014-01-01", "v": 0}, {"d": "2026-01-02", "v": 1}], horizon=5)
        self.assertAlmostEqual(result["averages"]["sh"], (106 / 101 - 1) * 100, places=2)
        self.assertEqual(result["samples"]["sh"], 1)

    def test_post_decision_excludes_decisions_before_index_launch(self):
        # Late-launching index (like STAR 50) must never count Fed decisions before its first bar.
        points = [{"d": f"2020-01-{index + 1:02d}", "c": 1000.0 + index * 20} for index in range(15)]
        steps = [
            {"d": "2014-01-01", "v": 0.125},
            {"d": "2015-12-16", "v": 0.375},
            {"d": "2018-12-20", "v": 2.375},
            {"d": "2020-01-03", "v": 2.125},
        ]
        result = _post_decision({"kc50": points}, steps, horizon=5)
        self.assertEqual(result["samples"]["kc50"], 1)
        self.assertAlmostEqual(result["averages"]["kc50"], (1140.0 / 1040.0 - 1) * 100, places=2)

    def test_segment_returns_use_nearest_closes(self):
        points = [
            {"d": "2026-01-02", "c": 100.0},
            {"d": "2026-01-30", "c": 90.0},
            {"d": "2026-02-27", "c": 99.0},
        ]
        phases = [{"kind": "up", "start": "2026-01-05", "end": "2026-02-25", "label": "加息①", "range": "26.01-26.02"}]
        result = _segment_returns({"sh": points}, phases)
        self.assertEqual(result[0]["returns"]["sh"], -1.0)

    def test_aligned_sampling_keeps_late_launching_index_contiguous(self):
        from datetime import date, timedelta

        start = date(2014, 1, 1)
        sh = [{"d": (start + timedelta(days=i)).isoformat(), "c": 2000.0 + i} for i in range(1200)]
        # Late-launching index (like STAR 50 / kc50) starts halfway through anchor span.
        kc_start = sh[700]["d"]
        kc = [{"d": p["d"], "c": 1000.0 + i} for i, p in enumerate(sh[700:])]
        aligned = _sample_aligned({"sh": sh, "kc50": kc}, anchor_id="sh", max_points=200)
        sh_dates = {p["d"] for p in aligned["sh"] if p["d"] >= kc_start}
        kc_dates = {p["d"] for p in aligned["kc50"]}
        # Every anchor trading day on/after kc50 launch must be present in kc50 with zero gaps.
        self.assertEqual(sh_dates, kc_dates)
        self.assertIn(kc[0]["d"], kc_dates)
        self.assertIn(kc[-1]["d"], kc_dates)


if __name__ == "__main__":
    unittest.main()
