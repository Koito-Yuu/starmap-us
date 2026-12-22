"""Offline checks for fund identity, data availability and per-class returns."""

import unittest
from unittest.mock import AsyncMock, patch

from server.data import funds, yahoo


class FundIdentityTests(unittest.TestCase):
    def test_directory_reads_named_columns_and_rejects_ambiguous_classes(self):
        data = {
            "fields": ["seriesId", "cik", "symbol", "classId"],
            "data": [
                ["S001", 42, "ONE", "C001"],
                ["S001", 42, "TWO", "C002"],
                ["S002", 42, "TWO", "C003"],
                ["S003", 42, "THREE", None],
                ["S004"],
            ],
        }
        self.assertEqual(funds._fund_identities(data), {"ONE": ["0000000042", "S001", "C001"]})

    def test_monthly_returns_must_belong_to_the_requested_class(self):
        raw = """<report xmlns="test"><seriesId>S001</seriesId>
            <monthlyTotReturn classId="C001" rtn1="1" rtn2="2" rtn3="3"/>
            <monthlyTotReturn classId="C002" rtn1="4" rtn2="5" rtn3="6"/></report>"""
        report = funds._parse_nport(raw, "C002")
        self.assertEqual(report["series_id"], "S001")
        self.assertEqual(report["share_classes"], 2)
        self.assertEqual(report["monthly_returns"], [{"class_id": "C002", "returns": [4, 5, 6]}])
        self.assertFalse(funds._parse_nport(raw, "C003")["monthly_returns"])
        self.assertFalse(funds._parse_nport(raw)["monthly_returns"])

    def test_no_disclosure_is_not_a_zero_position_portfolio(self):
        analytics = funds._concentration([], None, partial=True)
        self.assertEqual(analytics["basis"], "unavailable")
        for field in ("positions", "top10", "hhi", "coverage"):
            self.assertIsNone(analytics[field])


class FundDataTests(unittest.IsolatedAsyncioTestCase):
    async def test_registry_filings_are_filtered_by_series(self):
        rows = [{"accession": str(i)} for i in range(3)]
        heads = [OSError("offline"), {"series_id": "S002"}, {"series_id": "S001"}]
        with patch.object(funds, "_nport_header", new=AsyncMock(side_effect=heads)):
            self.assertEqual(await funds._match_nport("42", rows, "S001"), rows[2])
        with patch.object(funds, "_nport_header", new=AsyncMock(return_value={"series_id": "S002"})):
            self.assertIsNone(await funds._match_nport("42", rows[:1], "S001"))

    async def test_yahoo_fallback_checks_type_currency_and_exact_symbol(self):
        meta = {"instrumentType": "ETF", "currency": "USD", "symbol": "ONE"}
        with patch.object(yahoo.cache, "enabled", False):
            for overrides, expected in [
                ({}, "market_price"),
                ({"instrumentType": "MUTUALFUND"}, "nav"),
                ({"instrumentType": "EQUITY"}, None),
                ({"currency": "EUR"}, None),
                ({"symbol": "ONEB"}, None),
            ]:
                result = {"chart": {"result": [{"meta": {**meta, **overrides}}]}}
                with patch.object(yahoo.http, "get_json", new=AsyncMock(return_value=result)):
                    self.assertEqual((await yahoo.fund_meta("ONE")).get("price_kind"), expected)

    async def test_slow_prospectus_does_not_discard_verified_holdings(self):
        meta = {"cik": "42", "series_id": "S001", "class_id": "C002"}
        holding = {"name": "Issuer", "symbol": "XYZ", "value": 100, "weight": 50,
                   "asset_cat": "EC", "issuer_cat": "CORP", "country": "US"}
        report = {"holdings": [holding], "net_assets": 200}
        with (
            patch.object(funds, "_profile", return_value={"meta": {}, "bars": []}),
            patch.object(funds, "resolve_fund", return_value=meta),
            patch.object(funds, "_filings", return_value={"nport": [{}], "prospectus": [{}]}),
            patch.object(funds, "_nport_report", return_value=report),
            patch.object(funds, "_prospectus", side_effect=TimeoutError),
            patch.object(funds, "_ticker_names", return_value={}),
            patch.object(funds.hub, "daily_history", return_value={}),
        ):
            data = await funds._fund_report("ONE", {"XYZ"})
        self.assertEqual(data["source"], "sec_edgar_nport")
        self.assertEqual(data["overlap"][0]["weight"], 50)
        self.assertFalse(data["expense"])
