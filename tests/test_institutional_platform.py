import math
import unittest

import numpy as np

from server.data import analysis, edgar, official, portfolio_risk, stability, stock_research


class InstitutionalPlatformTests(unittest.TestCase):
    def test_score_stock_has_no_black_box_verdict_or_total(self):
        res = analysis.score_stock(
            {"symbol": "AAPL", "price": 200.0, "pe": 30.0, "pb": 40.0, "industry": "科技"},
            {"annual": [], "quarterly": []},
            [{"t": f"2025-01-{i+1:02d}", "c": 190.0 + i * 0.5} for i in range(25)],
            [{"symbol": "MSFT", "pe": 35.0, "pb": 12.0, "industry": "科技", "market_cap": 3e12}],
        )
        for forbidden in ("total", "verdict", "verdict_tone", "factors"):
            self.assertNotIn(forbidden, res)
        self.assertIn("metrics", res)
        self.assertIn("technical", res)

    def test_edgar_debt_no_double_count_additive_st_leases_and_restatement(self):
        # Case A: LongTermDebt (includes current portion) + LongTermDebtCurrent -> MUST NOT double count
        facts_a = {
            "entity": "Test Corp A",
            "tags": {
                "Revenues": [
                    ["2024-01-01", "2024-12-31", 1000.0, "2025-02-15", "10-K"],
                    ["2024-01-01", "2024-12-31", 1050.0, "2026-02-15", "10-K"],  # +5% restatement!
                ],
                "NetIncomeLoss": [["2024-01-01", "2024-12-31", 150.0, "2025-02-15", "10-K"]],
                "LongTermDebt": [["", "2024-12-31", 500.0, "2025-02-15", "10-K"]],
                "LongTermDebtCurrent": [["", "2024-12-31", 100.0, "2025-02-15", "10-K"]],
                "CommercialPaper": [["", "2024-12-31", 40.0, "2025-02-15", "10-K"]],
                "CashAndCashEquivalentsAtCarryingValue": [["", "2024-12-31", 120.0, "2025-02-15", "10-K"]],
                "MarketableSecuritiesCurrent": [["", "2024-12-31", 80.0, "2025-02-15", "10-K"]],
                "OperatingLeaseLiabilityCurrent": [["", "2024-12-31", 25.0, "2025-02-15", "10-K"]],
                "OperatingLeaseLiabilityNoncurrent": [["", "2024-12-31", 75.0, "2025-02-15", "10-K"]],
            },
        }
        rows_a = edgar._build_rows(facts_a, quarterly=False)
        self.assertEqual(len(rows_a), 1)
        row_a = rows_a[0]
        # Total debt = 500 (LongTermDebt) + 40 (CommercialPaper) = 540 (NOT 640!)
        self.assertAlmostEqual(row_a["total_debt"], 540.0, places=2)
        self.assertAlmostEqual(row_a["operating_lease_liability"], 100.0, places=2)
        self.assertAlmostEqual(row_a["total_debt_incl_leases"], 640.0, places=2)
        self.assertAlmostEqual(row_a["cash_and_st_inv"], 200.0, places=2)
        self.assertAlmostEqual(row_a["net_debt"], 340.0, places=2)
        self.assertEqual(row_a["first_filed"], "2025-02-15")
        self.assertEqual(row_a["filed"], "2026-02-15")
        self.assertEqual(len(row_a.get("_restated") or []), 1)

        # Case B: LongTermDebtNoncurrent + CommercialPaper + ShortTermBorrowings + LongTermDebtCurrent -> sum all 4
        facts_b = {
            "entity": "Test Corp B",
            "tags": {
                "Revenues": [["2024-01-01", "2024-12-31", 1000.0, "2025-02-15", "10-K"]],
                "LongTermDebtNoncurrent": [["", "2024-12-31", 400.0, "2025-02-15", "10-K"]],
                "LongTermDebtCurrent": [["", "2024-12-31", 100.0, "2025-02-15", "10-K"]],
                "CommercialPaper": [["", "2024-12-31", 50.0, "2025-02-15", "10-K"]],
                "ShortTermBorrowings": [["", "2024-12-31", 30.0, "2025-02-15", "10-K"]],
            },
        }
        rows_b = edgar._build_rows(facts_b, quarterly=False)
        self.assertAlmostEqual(rows_b[0]["total_debt"], 580.0, places=2)

    def test_official_csv_parsers(self):
        ofr_csv = (
            "Date,OFR FSI,Credit,Equity valuation,Safe assets,Funding,Volatility,United States,Other advanced economies,Emerging markets\n"
            + "\n".join(
                f"2026-01-{i+1:02d},{-1.5 + i*0.1:.3f},-0.4,-0.3,-0.2,-0.1,-0.5,-0.8,-0.5,-0.2"
                for i in range(15)
            )
        )
        parsed_ofr = official.parse_ofr_fsi_csv(ofr_csv, years=5)
        self.assertTrue(parsed_ofr["available"])
        self.assertEqual(len(parsed_ofr["latest"]["components"]), 5)
        self.assertIsNotNone(parsed_ofr["latest"]["percentile_all"])

        ebp_csv = "date,gz_spread,ebp,est_prob\n" + "\n".join(
            f"2025-{m:02d}-01,1.20,{ -0.2 + m*0.05:.3f},0.15" for m in range(1, 13)
        )
        parsed_ebp = official.parse_fed_ebp_csv(ebp_csv, years=5)
        self.assertTrue(parsed_ebp["available"])
        self.assertAlmostEqual(parsed_ebp["latest"]["rec_prob_12m"], 15.0, places=1)

    def test_growth_at_risk_non_crossing_and_left_tail_sensitivity(self):
        rng = np.random.default_rng(42)
        gdpc1 = []
        nfci = []
        level = 100.0
        for idx in range(120):
            y = 1995 + idx // 4
            m = (idx % 4) * 3 + 1
            day = f"{y:04d}-{m:02d}-01"
            cond = float(rng.normal(0.0, 0.7))
            # Asymmetric left-tail shock when NFCI > 0.5
            shock = float(rng.normal(-2.5, 1.2)) if cond > 0.5 else float(rng.normal(0.6, 0.35))
            level *= 1.0 + shock / 400.0
            gdpc1.append({"d": day, "v": round(level, 3)})
            nfci.append({"d": day, "v": round(cond, 3)})
        gar = stability.growth_at_risk(gdpc1, nfci)
        self.assertTrue(gar["available"])
        cur = gar["current"]
        self.assertLessEqual(cur["q05"], cur["q25"])
        self.assertLessEqual(cur["q25"], cur["q50"])
        self.assertLessEqual(cur["q50"], cur["q75"])
        self.assertLessEqual(cur["q75"], cur["q95"])
        self.assertLess(gar["stress_plus_1sd_nfci"]["q05_shift"], 0.0)

    def test_pit_valuation_bands_zero_lookahead_and_tsr_additivity(self):
        # 200 trading sessions across 2024–2025
        bars = []
        for i in range(200):
            y = 2024 if i < 100 else 2025
            d_idx = (i % 100)
            m = d_idx // 10 + 1
            d = (d_idx % 10) * 2 + 1
            bars.append({"t": f"{y:04d}-{m:02d}-{d:02d}", "c": 100.0 * (1.0 + i * 0.002)})
        annual_rows = [
            {
                "date": "2023-12-31",
                "first_filed": "2024-02-01",
                "filed": "2024-02-01",
                "revenue": 1000.0,
                "net_income": 100.0,
                "fcf": 110.0,
                "equity": 500.0,
                "shares_diluted": 20.0,
                "eps_diluted": 5.0,
            },
            {
                "date": "2024-12-31",
                "first_filed": "2025-02-01",
                "filed": "2025-02-01",
                "revenue": 1200.0,
                "net_income": 150.0,
                "fcf": 160.0,
                "equity": 600.0,
                "shares_diluted": 19.0,
                "eps_diluted": 7.89,
            },
        ]
        bands = stock_research.pit_valuation_bands(bars, [], annual_rows, is_financial=False)
        self.assertTrue(bands["available"])
        pe_band = bands["bands"]["pe"]
        # First valid PIT observation must be on/after first_filed 2024-02-01 (no look-ahead into Jan 2024!)
        self.assertGreaterEqual(pe_band["start"], "2024-02-01")

        tsr = stock_research.tsr_decomposition(bars, annual_rows)
        self.assertTrue(tsr["available"])
        by_key = {item["key"]: item["value"] for item in tsr["items"]}
        parts_sum = by_key["revenue"] + by_key["margin"] + by_key["shares"] + by_key["multiple"]
        self.assertAlmostEqual(parts_sum, by_key["total"], delta=0.3)

        # Financial Residual Income fair P/B check: (ROE 15 - g 2.5) / (Ke 9.25 - g 2.5) = 1.85x
        lens = stock_research.sector_and_credit_lens(
            {"pb": 2.0}, annual_rows[-1], {"roe": 15.0}, {}, {}, {"beta": 1.0}, is_financial=True, rf_pct=4.25
        )
        self.assertAlmostEqual(lens["financial_rim"]["fair_pb"], (15.0 - 2.5) / (9.25 - 2.5), places=2)

    def test_pit_bands_synthesizes_q4_and_rejects_gapped_quarters(self):
        # 2024 has Q1, Q2, Q3 (NI=20 each) + FY (NI=100 => Q4=40!).
        # 2025 has Q1 (NI=25). Rolling TTM at 2025 Q1 must be 20+20+40+25 = 105 (NOT 20+20+20+25 = 85!).
        bars = [{"t": f"2025-{(i // 20) + 1:02d}-{(i % 20) + 1:02d}", "c": 105.0} for i in range(120)]
        annual = [
            {"date": "2024-12-31", "first_filed": "2025-02-01", "net_income": 100.0, "shares_diluted": 10.0, "eps_diluted": 10.0, "equity": 200.0}
        ]
        quarterly = [
            {"date": "2024-03-31", "first_filed": "2024-05-01", "net_income": 20.0, "shares_diluted": 10.0, "equity": 170.0},
            {"date": "2024-06-30", "first_filed": "2024-08-01", "net_income": 20.0, "shares_diluted": 10.0, "equity": 180.0},
            {"date": "2024-09-30", "first_filed": "2024-11-01", "net_income": 20.0, "shares_diluted": 10.0, "equity": 190.0},
            {"date": "2025-03-31", "first_filed": "2025-05-01", "net_income": 25.0, "shares_diluted": 10.0, "equity": 210.0},
        ]
        bands = stock_research.pit_valuation_bands(bars, quarterly, annual, is_financial=False)
        self.assertTrue(bands["available"])
        # At 2025-06 (after 2025-05-01), EPS TTM = 105 / 10 = 10.5 -> P/E = 105 / 10.5 = 10.0x!
        self.assertAlmostEqual(bands["bands"]["pe"]["current"], 10.0, places=2)

    def test_portfolio_risk_psr_ewma_ledoit_wolf_and_factors(self):
        rng = np.random.default_rng(7)
        n = 260
        dates = [f"2025-{(i // 22) + 1:02d}-{(i % 22) + 1:02d}" for i in range(n)]
        r_spy = rng.normal(0.0005, 0.01, size=n)
        r_tlt = rng.normal(0.0001, 0.008, size=n)
        # Portfolio = 1.5 * SPY + 0.3 * TLT + tiny noise
        r_port = 1.5 * r_spy + 0.3 * r_tlt + rng.normal(0.0003, 0.001, size=n)

        psr = portfolio_risk.probabilistic_sharpe_ratio(r_port)
        self.assertTrue(psr["available"])
        self.assertIsNotNone(psr["psr_pct"])

        ewma = portfolio_risk.ewma_volatility(r_port)
        self.assertIsNotNone(ewma)
        self.assertGreater(ewma, 0.0)

        mat = np.column_stack([r_spy, r_tlt, r_port])
        lw = portfolio_risk.ledoit_wolf_risk(mat, np.array([0.4, 0.3, 0.3]))
        self.assertTrue(lw["available"])
        self.assertGreaterEqual(lw["shrinkage"], 0.0)
        self.assertLessEqual(lw["shrinkage"], 1.0)

        def _to_bars(rets):
            px = 100.0
            out = [{"t": "2024-12-31", "c": px}]
            for d, r in zip(dates, rets):
                px *= 1.0 + float(r)
                out.append({"t": d, "c": px})
            return out

        factor_bars = {"SPY": _to_bars(r_spy), "TLT": _to_bars(r_tlt)}
        fm = portfolio_risk.etf_factor_regression(dates, list(r_port), factor_bars)
        self.assertTrue(fm["available"])
        by_k = {f["key"]: f["beta"] for f in fm["factors"]}
        self.assertAlmostEqual(by_k["mkt"], 1.5, delta=0.05)
        self.assertAlmostEqual(by_k["rate"], 0.3, delta=0.05)
        self.assertGreater(fm["r_squared"], 98.0)
        self.assertEqual(len(fm["scenarios"]), 4)


if __name__ == "__main__":
    unittest.main()
