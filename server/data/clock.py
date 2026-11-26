"""交易时段感知的缓存时长。

盘中高频数据使用短 TTL，休市后自动放宽，避免无意义的上游请求。
"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from server.config import MARKET_HOLIDAYS_2026

ET = ZoneInfo("America/New_York")
REGULAR_OPEN_MINUTES = 9 * 60 + 30
REGULAR_CLOSE_MINUTES = 16 * 60


def is_trading_day(now: datetime | None = None) -> bool:
    moment = now.astimezone(ET) if now else datetime.now(ET)
    return moment.weekday() < 5 and moment.date().isoformat() not in MARKET_HOLIDAYS_2026


def is_market_open(now: datetime | None = None) -> bool:
    moment = now.astimezone(ET) if now else datetime.now(ET)
    if not is_trading_day(moment):
        return False
    minutes = moment.hour * 60 + moment.minute
    return REGULAR_OPEN_MINUTES <= minutes < REGULAR_CLOSE_MINUTES


def live_ttl(open_ttl: float, closed_ttl: float, now: datetime | None = None) -> float:
    return open_ttl if is_market_open(now) else closed_ttl
