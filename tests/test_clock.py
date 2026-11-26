import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

from server.data.clock import is_market_open, is_trading_day, live_ttl

ET = ZoneInfo("America/New_York")


def et(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=ET)


class MarketClockTests(unittest.TestCase):
    def test_regular_session_is_open(self):
        self.assertTrue(is_market_open(et("2026-11-06T10:00:00")))
        self.assertTrue(is_market_open(et("2026-11-06T09:30:00")))
        self.assertFalse(is_market_open(et("2026-11-06T16:00:00")))

    def test_before_open_and_after_close_are_closed(self):
        self.assertFalse(is_market_open(et("2026-11-06T08:00:00")))
        self.assertFalse(is_market_open(et("2026-11-06T19:00:00")))

    def test_weekend_and_holiday_are_closed(self):
        self.assertFalse(is_trading_day(et("2026-11-07T10:00:00")))
        self.assertFalse(is_market_open(et("2026-11-07T10:00:00")))
        self.assertFalse(is_market_open(et("2026-12-25T10:00:00")))

    def test_live_ttl_switches_by_session(self):
        self.assertEqual(live_ttl(60, 900, et("2026-11-06T10:00:00")), 60)
        self.assertEqual(live_ttl(60, 900, et("2026-11-06T20:00:00")), 900)
        self.assertEqual(live_ttl(60, 900, et("2026-11-07T10:00:00")), 900)


if __name__ == "__main__":
    unittest.main()
