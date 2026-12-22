"""Exercise the portfolio route with local histories and a real common-day calculation."""

import unittest
from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

from server.routers import portfolio


class PortfolioSourcesTests(unittest.IsolatedAsyncioTestCase):
    async def run_portfolio(self, benchmark_basis="adjusted", symbol="TEST", unavailable=False):
        request = AsyncMock()
        request.json.return_value = {
            "holdings": [{"symbol": symbol, "weight": 100}],
            "benchmark": "SPY", "range": "1Y", "rebalance": "quarterly",
        }

        async def candles(code, timeframe):
            self.assertEqual(timeframe, "1Y")
            if code == "SPY" and unavailable:
                raise TimeoutError()
            start = date(2025, 1, 1)
            days = [start + timedelta(days=i) for i in range(120)]
            return {
                "source": "yahoo" if code == "SPY" else "eastmoney",
                "price_basis": benchmark_basis if code == "SPY" else "forward_adjusted",
                "bars": [{"t": day.isoformat(), "c": 100 + i * .1 + (i % 3) * .4}
                         for i, day in enumerate(days) if day.weekday() < 5],
            }

        with (
            patch.object(portfolio.eastmoney, "candles", side_effect=candles) as fetch,
            patch.object(portfolio.eastmoney, "universe", return_value={"items": []}),
            patch.object(portfolio.eastmoney, "quotes", return_value=[]),
        ):
            response = await portfolio.backtest(request)
        self.assertFalse(response["empty"])
        self.assertEqual(fetch.await_count, len({symbol, "SPY"}))
        return response

    async def test_tracks_actual_source_and_deduplicates_benchmark(self):
        for symbol in ("TEST", "SPY"):
            result = await self.run_portfolio(symbol=symbol)
            self.assertEqual(result["benchmark_source"], "yahoo")
            self.assertEqual(result["benchmark_price_basis"], "adjusted")
            self.assertEqual(len(result["performance"]["benchmark"]), len(result["performance"]["dates"]))

    async def test_mixed_raw_prices_suppress_relative_metrics(self):
        result = await self.run_portfolio(benchmark_basis="raw")
        self.assertIsNone(result["benchmark_source"])
        self.assertFalse(result["performance"]["benchmark"])
        self.assertIsNone(result["metrics"]["beta"])
        self.assertIn("复权口径不一致", "".join(result["warnings"]))

    async def test_lost_benchmark_keeps_absolute_performance(self):
        result = await self.run_portfolio(unavailable=True)
        self.assertIsNone(result["benchmark_source"])
        self.assertTrue(result["performance"]["portfolio"])
        self.assertFalse(result["performance"]["benchmark"])
        self.assertIn("缺少 SPY", "".join(result["warnings"]))
