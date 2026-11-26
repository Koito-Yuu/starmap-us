"""BEA 官方发布日历（PCE）。

FRED/BLS 的网页在当前网络不可访问，BEA 日程与新闻稿可以正常读取；
这里解析最近一期 PCE 的实际发布日与下一期预定发布日，供宏观卡片标注。
"""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from server.config import BROWSER_UA, CACHE_DIR
from server.data import fred
from server.data.cache import JsonCache
from server.data.http import UpstreamError, http

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
ET = ZoneInfo("America/New_York")

SCHEDULE_URL = "https://www.bea.gov/news/schedule"
RELEASE_URL = "https://www.bea.gov/news/{year}/personal-income-and-outlays-{month}-{year}"
HEADERS = {"User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml"}
MONTHS = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
]

# 日程表每一行：发布日期（无年份）+ 数据月份与年份。
# 必须先按 <tr> 切分，否则 .*? 会跨行把别的发布日期和 PCE 标题错配。
_ROW_SPLIT_RE = re.compile(r"<tr[^>]*>([\s\S]*?)</tr>", re.I)
_ROW_RE = re.compile(
    r"release-date[^>]*>\s*(?:<div[^>]*>)?\s*([A-Z][a-z]+)\s+(\d{1,2})\s*</div>"
    r"[\s\S]*?Personal Income and Outlays,\s*([A-Z][a-z]+)\s+(\d{4})",
    re.S,
)
# 新闻稿：EMBARGOED UNTIL RELEASE AT 8:30 a.m. EST, Wednesday, November 25, 2026
_RELEASE_RE = re.compile(
    r"RELEASE AT[^,]*,\s*(?:[A-Z][a-z]+,\s*)?([A-Z][a-z]+)\s+(\d{1,2}),\s*(\d{4})",
    re.I,
)


def _month_number(name: str) -> int | None:
    lowered = name.strip().lower()
    return MONTHS.index(lowered) + 1 if lowered in MONTHS else None


def _iso(year: int, month: int, day: int) -> str | None:
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _schedule_dates(html: str) -> list[str]:
    """返回日程表中所有 PCE 发布日（ISO），按时间升序。"""
    rows: list[str] = []
    for block in _ROW_SPLIT_RE.findall(html):
        match = _ROW_RE.search(block)
        if not match:
            continue
        release_month, release_day, data_month, data_year = match.groups()
        month = _month_number(release_month)
        data_month_number = _month_number(data_month)
        if not month or not data_month_number:
            continue
        year = int(data_year)
        # 发布月早于或等于数据月时，发布发生在下一年（如 1 月发布 12 月数据）。
        if month <= data_month_number:
            year += 1
        value = _iso(year, month, int(release_day))
        if value:
            rows.append(value)
    return sorted(set(rows))


def _published_date(html: str) -> str | None:
    match = _RELEASE_RE.search(html)
    if not match:
        return None
    month = _month_number(match.group(1))
    if not month:
        return None
    return _iso(int(match.group(3)), month, int(match.group(2)))


async def _fetch(url: str) -> str:
    return await http.get_text(url, headers=HEADERS, retries=0, timeout=15)


async def _build() -> dict[str, Any]:
    points = await fred.series_raw("PCEPILFE", years=1)
    latest = points[-1]["d"] if points else None
    schedule_html = ""
    news_html = ""
    tasks = [_fetch(SCHEDULE_URL)]
    if latest:
        observed = datetime.strptime(latest, "%Y-%m-%d")
        tasks.append(
            _fetch(
                RELEASE_URL.format(
                    year=observed.year,
                    month=MONTHS[observed.month - 1],
                )
            )
        )
    results = await asyncio.gather(*tasks, return_exceptions=True)
    if isinstance(results[0], str):
        schedule_html = results[0]
    elif isinstance(results[0], BaseException):
        logger.info("BEA schedule unavailable: %s", results[0])
    if len(results) > 1:
        if isinstance(results[1], str):
            news_html = results[1]
        elif isinstance(results[1], BaseException):
            logger.info("BEA PCE release page unavailable: %s", results[1])

    schedule = _schedule_dates(schedule_html)
    today = datetime.now(ET).date().isoformat()
    upcoming = [item for item in schedule if item >= today]
    published = _published_date(news_html)
    if not upcoming and not published:
        raise UpstreamError("BEA release dates unavailable")
    return {
        "available": True,
        "release_name": "Personal Income and Outlays",
        "latest_period": latest,
        "published": published,
        "next_release": upcoming[0] if upcoming else None,
        "source": "BEA",
        "source_url": SCHEDULE_URL,
    }


async def pce_release() -> dict[str, Any]:
    """最近一期 PCE 的发布日与下一期日程；失败时返回 available=False。"""
    try:
        return await cache.get("bea:pce-release:v2", 6 * 3600, _build)
    except Exception as exc:
        logger.info("PCE release dates unavailable: %s", exc)
        return {"available": False, "error": str(exc)}
