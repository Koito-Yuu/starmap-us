import json
import math
import unittest

from server.data import analysis, edgar, stock_research


def _sample_sec_rows() -> list[dict]:
    """Two healthy improving annual rows (FY2024 -> FY2025) for a non-financial firm."""
    return [
        {
            "date": "2024-09-28",
            "revenue": 100_000.0,
            "gross_profit": 42_000.0,
            "operating_income": 25_000.0,
            "pretax_income": 24_000.0,
            "net_income": 20_000.0,
            "ocf": 24_000.0,
            "capex": -4_000.0,
            "fcf": 20_000.0,
            "sbc": 3_000.0,
            "fcf_ex_sbc": 17_000.0,
            "depreciation": 5_000.0,
            "ebitda": 30_000.0,
            "sga": 12_000.0,
            "interest_expense": 1_000.0,
            "receivables": 10_000.0,
            "ppe": 25_000.0,
            "current_assets": 45_000.0,
            "current_liabilities": 30_000.0,
            "total_assets": 100_000.0,
            "total_liabilities": 55_000.0,
            "long_term_debt": 22_000.0,
            "short_term_debt": 3_000.0,
            "total_debt": 25_000.0,
            "cash": 20_000.0,
            "net_debt": 5_000.0,
            "retained_earnings": 35_000.0,
            "equity": 45_000.0,
            "shares_diluted": 1_000.0,
            "dividends_paid": -3_000.0,
            "buybacks": -5_000.0,
        },
        {
            "date": "2025-09-27",
            "revenue": 115_000.0,
            "gross_profit": 51_750.0,
            "operating_income": 32_000.0,
            "pretax_income": 31_000.0,
            "net_income": 26_000.0,
            "ocf": 31_000.0,
            "capex": -4_500.0,
            "fcf": 26_500.0,
            "sbc": 3_200.0,
            "fcf_ex_sbc": 23_300.0,
            "depreciation": 5_500.0,
            "ebitda": 37_500.0,
            "sga": 13_000.0,
            "interest_expense": 900.0,
            "receivables": 11_000.0,
            "ppe": 26_000.0,
            "current_assets": 54_000.0,
            "current_liabilities": 31_000.0,
            "total_assets": 108_000.0,
            "total_liabilities": 54_000.0,
            "long_term_debt": 19_000.0,
            "short_term_debt": 2_000.0,
            "total_debt": 21_000.0,
            "cash": 26_000.0,
            "net_debt": -5_000.0,
            "retained_earnings": 46_000.0,
            "equity": 54_000.0,
            "shares_diluted": 980.0,
            "dividends_paid": -3_200.0,
            "buybacks": -8_000.0,
        },
    ]


class StockResearchTests(unittest.TestCase):
    def test_piotroski_perfect_score_and_deterioration(self):
        rows = _sample_sec_rows()
        res = stock_research.piotroski_f_score(rows)
        self.assertTrue(res["available"])
        self.assertEqual(res["score"], 9)
        self.assertEqual(res["max_score"], 9)
        self.assertEqual(res["tone"], "ok")

        # Deteriorating second year should drop score substantially
        weak = [rows[0], dict(rows[1])]
        weak[1].update(
            {
                "net_income": -2_000.0,
                "ocf": -5_000.0,
                "gross_profit": 35_000.0,
                "revenue": 85_000.0,
                "long_term_debt": 40_000.0,
                "current_assets": 25_000.0,
                "shares_diluted": 1_200.0,
            }
        )
        res_weak = stock_research.piotroski_f_score(weak)
        self.assertLessEqual(res_weak["score"], 2)
        self.assertEqual(res_weak["tone"], "danger")

    def test_altman_z_formula_and_financial_exclusion(self):
        row = _sample_sec_rows()[-1]
        z = stock_research.altman_z_score(row, market_cap=400_000.0, is_financial=False)
        self.assertTrue(z["available"])
        expected = (
            1.2 * (54_000 - 31_000) / 108_000
            + 1.4 * 46_000 / 108_000
            + 3.3 * 32_000 / 108_000
            + 0.6 * 400_000 / 54_000
            + 1.0 * 115_000 / 108_000
        )
        self.assertAlmostEqual(z["score"], round(expected, 2), places=2)
        self.assertEqual(z["tone"], "ok")

        z_fin = stock_research.altman_z_score(row, market_cap=400_000.0, is_financial=True)
        self.assertFalse(z_fin["available"])
        self.assertFalse(z_fin["applicable"])

    def test_beneish_m_clean_vs_aggressive_and_financial_exclusion(self):
        rows = _sample_sec_rows()
        clean = stock_research.beneish_m_score(rows, is_financial=False)
        self.assertTrue(clean["available"])
        self.assertLess(clean["score"], -1.78)
        self.assertEqual(clean["tone"], "ok")

        # Inflated receivables + sudden surge in revenue + high positive accruals
        manip = [rows[0], dict(rows[1])]
        manip[1].update(
            {
                "revenue": 160_000.0,
                "receivables": 48_000.0,
                "gross_profit": 50_000.0,
                "net_income": 35_000.0,
                "ocf": 2_000.0,
            }
        )
        flagged = stock_research.beneish_m_score(manip, is_financial=False)
        self.assertTrue(flagged["available"])
        self.assertGreater(flagged["score"], -1.78)
        self.assertEqual(flagged["tone"], "warning")

        fin = stock_research.beneish_m_score(rows, is_financial=True)
        self.assertFalse(fin["available"])
        self.assertFalse(fin["applicable"])

    def test_dupont_five_factor_identity(self):
        rows = _sample_sec_rows()
        dup = stock_research.dupont_five_factor(rows)
        self.assertTrue(dup["available"])
        latest = dup["latest"]
        product = (
            latest["tax_burden"]
            * latest["interest_burden"]
            * (latest["operating_margin"] / 100.0)
            * latest["asset_turnover"]
            * latest["equity_multiplier"]
            * 100.0
        )
        self.assertAlmostEqual(product, latest["roe"], delta=0.8)
        self.assertTrue(dup["driver"])

    def test_reverse_dcf_roundtrip_and_matrix_monotonicity(self):
        rows = _sample_sec_rows()
        ratios = edgar._annual_ratios(rows)
        # Verify SEC leverage ratio fix (% rather than 0-1 fraction)
        self.assertGreater(ratios[-1]["debt_to_assets"], 10.0)
        self.assertAlmostEqual(ratios[-1]["debt_to_assets"], 21_000.0 / 108_000.0 * 100.0, places=1)

        quote = {"price": 400.0, "market_cap": 392_000.0}
        dcf = stock_research.roic_wacc_and_dcf(
            quote,
            rows[-1],
            ratios[-1],
            {"fcf_cagr": 12.0, "revenue_cagr": 10.0},
            beta=1.1,
            rf_pct=4.25,
            is_financial=False,
        )
        self.assertTrue(dcf["available"])
        self.assertIsNotNone(dcf["implied_g5_pct"])
        ev_check = stock_research._two_stage_dcf_ev(
            dcf["fcf_base"],
            dcf["implied_g5_pct"] / 100.0,
            dcf["wacc"] / 100.0,
            dcf["terminal_g_pct"] / 100.0,
        )
        market_ev = quote["market_cap"] + rows[-1]["net_debt"]
        self.assertIsNotNone(ev_check)
        self.assertAlmostEqual(ev_check / market_ev, 1.0, delta=0.01)

        # Sensitivity matrix: 5x5, monotonic in WACC (down) and terminal g (up)
        matrix = dcf["matrix"]
        self.assertEqual(len(matrix), 5)
        self.assertEqual(len(matrix[0]), 5)
        self.assertGreater(matrix[0][2]["price"], matrix[4][2]["price"])
        self.assertLess(matrix[2][0]["price"], matrix[2][4]["price"])

        fin_dcf = stock_research.roic_wacc_and_dcf(quote, rows[-1], ratios[-1], None, beta=1.0, is_financial=True)
        self.assertFalse(fin_dcf["available"])
        self.assertFalse(fin_dcf["applicable"])

    def test_factor_risk_capm_beta_and_json_safety(self):
        # Construct 260 days where stock daily return = 2.0 * SPY daily return
        spy_bars = []
        stk_bars = []
        p_m = 100.0
        p_s = 50.0
        for i in range(260):
            day = f"2025-{(i // 22) + 1:02d}-{(i % 22) + 1:02d}"
            r_m = 0.012 if i % 3 == 0 else (-0.008 if i % 3 == 1 else 0.004)
            r_s = 2.0 * r_m
            if i > 0:
                p_m *= 1.0 + r_m
                p_s *= 1.0 + r_s
            spy_bars.append({"t": day, "o": p_m, "h": p_m * 1.01, "l": p_m * 0.99, "c": p_m, "v": 1_000_000})
            stk_bars.append({"t": day, "o": p_s, "h": p_s * 1.01, "l": p_s * 0.99, "c": p_s, "v": 2_000_000})

        risk = stock_research.factor_risk_profile(stk_bars, spy_bars, rf_pct=4.0)
        self.assertTrue(risk["available"])
        self.assertAlmostEqual(risk["beta"], 2.0, delta=0.05)
        self.assertGreater(risk["r2_spy"], 0.99)
        self.assertEqual(risk["rs_series"][0]["v"], 100.0)
        self.assertIsNotNone(risk["mom_12_1"])

        # Verify new technical indicator series (EMA, RVOL20, Mansfield RS)
        ind = analysis.indicator_series(stk_bars, spy_bars=spy_bars)
        self.assertIn("ema20", ind)
        self.assertIn("rvol20", ind)
        self.assertIn("rs", ind)
        self.assertIsNotNone(ind["ema20"][-1])
        self.assertAlmostEqual(ind["rvol20"][-1], 1.0, places=2)
        self.assertIsNotNone(ind["rs"]["mansfield"][-1])

        # Verify full build_research payload serializes cleanly to strict JSON
        rows = _sample_sec_rows()
        ratios = edgar._annual_ratios(rows)
        payload = stock_research.build_research(
            symbol="TEST",
            quote={"price": 400.0, "market_cap": 392_000.0, "pe": 15.1, "pb": 7.2, "industry": "科技"},
            bars=stk_bars,
            spy_bars=spy_bars,
            sec_payload={
                "available": True,
                "is_financial": False,
                "annual": {"rows": rows, "ratios": ratios},
                "trend": {"fcf_cagr": 12.0, "revenue_cagr": 10.0},
            },
            score={"metrics": {"pe": 15.1, "pb": 7.2}, "technical": {"rsi14": 58.0, "dist_ma200_pct": 8.0}},
            rf_pct=4.25,
        )
        encoded = json.dumps(payload, allow_nan=False)
        self.assertIn('"piotroski"', encoded)
        self.assertEqual(len(payload["pillars"]), 5)


if __name__ == "__main__":
    unittest.main()
