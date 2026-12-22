from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime
from typing import Any, Coroutine, TypeVar
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query

from server.config import CACHE_DIR, MACRO_SERIES
from server.data import brief, eastmoney, fred, hub, nasdaq, tencent, yahoo
from server.data.cache import JsonCache
from server.data.clock import is_market_open

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["market"])
ET = ZoneInfo("America/New_York")
T = TypeVar("T")


async def safe(
    coro: Coroutine[Any, Any, T],
    default: T,
    label: str,
    warnings: list[str],
    timeout: float = 8.0,
) -> T:
    try:
        return await asyncio.wait_for(coro, timeout=timeout)
    except asyncio.TimeoutError:
        logger.warning("%s timed out after %.1fs", label, timeout)
        warnings.append(f"{label} 响应超时")
        return default
    except Exception as exc:
        logger.warning("%s failed: %s", label, exc)
        warnings.append(f"{label} 数据暂不可用")
        return default


cache = JsonCache(CACHE_DIR)
_TTL_OPEN = 60.0
_TTL_CLOSED = 15 * 60.0


def _overview_ttl() -> float:
    """首页每分钟轮询：盘中 60s 重建，休市后 15 分钟即可。"""
    return _TTL_OPEN if is_market_open() else _TTL_CLOSED


async def _fresh_heatmap(items: list[dict[str, Any]], limit: int = 180) -> list[dict[str, Any]]:
    """Heatmap composition from the cap-ranked snapshot, colors refreshed by live quotes."""
    roster = [
        item
        for item in items
        if not item.get("is_etf") and item.get("market_cap") and item["market_cap"] > 0
    ]
    roster.sort(key=lambda item: item.get("market_cap") or 0, reverse=True)
    roster = roster[:limit]
    if not roster:
        try:
            fallback = await nasdaq.screener_universe(limit)
        except Exception as exc:
            logger.info("heatmap roster fallback unavailable: %s", exc)
            fallback = []
        roster = [
            item
            for item in fallback
            if not item.get("is_etf") and item.get("market_cap")
        ][:limit]
    if not roster:
        return []
    try:
        quotes = await tencent.batch_quotes(
            [item["symbol"] for item in roster], concurrency=6
        )
    except Exception as exc:
        logger.info("heatmap live quotes unavailable: %s", exc)
        quotes = []
    live = {quote.get("symbol"): quote for quote in quotes if quote.get("symbol")}
    result = []
    for item in roster:
        quote = live.get(item["symbol"]) or {}
        change_pct = quote.get("change_pct")
        if change_pct is None:
            change_pct = item.get("change_pct")
        if change_pct is None:
            continue
        result.append(
            {
                "symbol": item["symbol"],
                "name": item.get("name"),
                "change_pct": change_pct,
                "market_cap": item.get("market_cap"),
                "industry": item.get("industry"),
            }
        )
    return result


async def _universe_snapshot(universe_limit: int, warnings: list[str]) -> dict[str, Any]:
    """优先短等刷新；超时后回退任意可用快照，避免把上游故障当成页面告警。"""
    try:
        return await asyncio.wait_for(eastmoney.universe(universe_limit), timeout=6)
    except Exception:
        snapshot = eastmoney.cached_universe(universe_limit)
        if snapshot:
            return snapshot
        warnings.append("全市场快照暂不可用")
        return {"items": []}


async def _earnings_calendar() -> list[dict[str, Any]]:
    """财报日历是可选模块：失败时回退旧缓存或空列表，不打断首页。"""
    try:
        return await asyncio.wait_for(nasdaq.earnings_calendar(7), timeout=4)
    except Exception:
        cached = nasdaq.cached_earnings(7)
        return cached if cached is not None else []


async def _etf_trends(warnings: list[str]) -> dict[str, Any]:
    # The overview keys identify quote cards. The related funds have their own identities.
    funds = {"SPX": "SPY", "COMP": "QQQ", "DJIA": "DIA", "IWM": "IWM"}
    histories = await asyncio.gather(*(
        safe(hub.daily_history(code, 80), {}, f"{code} 日线", warnings, timeout=7)
        for code in funds.values()
    ))
    return brief.compare_etfs(dict(zip(funds, histories)), datetime.now(ET))


async def _build_overview(universe_limit: int) -> dict[str, Any]:
    warnings: list[str] = []
    indices, trends, sectors, universe_data, movers, news, earnings, macro = await asyncio.gather(
        safe(eastmoney.indices(), [], "指数行情", warnings, timeout=6),
        safe(_etf_trends(warnings), {}, "ETF 走势", warnings, timeout=9),
        safe(eastmoney.sector_performance(), [], "板块表现", warnings, timeout=7),
        _universe_snapshot(universe_limit, warnings),
        safe(eastmoney.movers(), {"gainers": [], "losers": [], "active": []}, "异动榜", warnings, timeout=7),
        safe(eastmoney.fast_news(20), [], "市场快讯", warnings, timeout=5),
        _earnings_calendar(),
        _macro_cards_optional(),
    )
    items = universe_data.get("items") or []
    heatmap = await _fresh_heatmap(items)
    return {
        "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        "status": eastmoney.market_status(),
        "indices": indices,
        "sparklines": trends.get("sparklines", {}),
        "trend_dates": trends.get("trend_dates", []),
        "trend_details": trends.get("trend_details", {}),
        "sectors": sectors,
        "breadth": _breadth(items),
        "heatmap": heatmap,
        "movers": movers,
        "news": news,
        "earnings": earnings,
        "macro": macro,
        "universe": {
            "sample": len(items),
            "total": universe_data.get("total_market"),
            "source": universe_data.get("source"),
            "updated_at": universe_data.get("updated_at"),
        },
        "warnings": warnings,
    }


@router.get("/market/overview")
async def overview(universe_limit: int = Query(3000, ge=300, le=4000)) -> dict[str, Any]:
    # 磁盘持久化 + SWR：重启后仍能立即返回上一次完整快照，再后台重建。
    return await cache.get_swr(
        f"market:overview:v4:{universe_limit}",
        _overview_ttl(),
        lambda: _build_overview(universe_limit),
        persist=True,
        max_stale=3600,
    )


def _breadth(items: list[dict[str, Any]]) -> dict[str, Any]:
    changes = [
        float(item["change_pct"])
        for item in items
        if not item.get("is_etf") and item.get("change_pct") is not None
    ]
    if not changes:
        return {
            "sample": 0,
            "advancers": 0,
            "decliners": 0,
            "unchanged": 0,
            "up_ratio": None,
            "median_change": None,
            "avg_change": None,
        }
    advancers = sum(1 for value in changes if value > 0.05)
    decliners = sum(1 for value in changes if value < -0.05)
    unchanged = len(changes) - advancers - decliners
    ordered = sorted(changes)
    middle = len(ordered) // 2
    median = ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2
    return {
        "sample": len(changes),
        "advancers": advancers,
        "decliners": decliners,
        "unchanged": unchanged,
        "up_ratio": round(advancers / len(changes) * 100, 1),
        "median_change": round(median, 2),
        "avg_change": round(sum(changes) / len(changes), 2),
    }


_CARD_REFRESH: set[str] = set()
_CARD_TASKS: set[asyncio.Task] = set()


def _refresh_card(series_id: str) -> None:
    """卡片先用磁盘旧值渲染，随后在后台刷新 FRED 序列。"""
    if series_id in _CARD_REFRESH:
        return
    _CARD_REFRESH.add(series_id)

    async def run() -> None:
        try:
            await fred.series_raw(series_id, years=1)
        except Exception:
            pass
        finally:
            _CARD_REFRESH.discard(series_id)

    task = asyncio.create_task(run())
    _CARD_TASKS.add(task)
    task.add_done_callback(_CARD_TASKS.discard)


async def _macro_cards() -> list[dict[str, Any]]:
    def build(series_id: str, points: list[dict[str, Any]], label: str | None, decimals: int) -> dict[str, Any] | None:
        if not points:
            return None
        meta = MACRO_SERIES[series_id]
        latest = points[-1]
        previous = points[-2] if len(points) > 1 else None
        return {
            "id": series_id,
            "label": label or meta["label"],
            "value": latest["v"],
            "unit": meta["unit"],
            "decimals": decimals,
            "delta": round(latest["v"] - previous["v"], 4) if previous else None,
            "delta_label": "较前值",
            "as_of": latest["d"],
        }

    async def card(series_id: str, label: str | None = None, decimals: int = 2) -> dict[str, Any] | None:
        cached = fred.cached_series(series_id, years=1)
        if cached:
            _refresh_card(series_id)
            return build(series_id, cached, label, decimals)
        try:
            points = await asyncio.wait_for(fred.series_raw(series_id, years=1), timeout=3)
        except Exception:
            return None
        return build(series_id, points, label, decimals)

    results = await asyncio.gather(
        card("VIXCLS", "VIX 恐慌指数"),
        card("DGS10", "10 年期美债收益率", 3),
        card("T10Y2Y", "10Y-2Y 利差"),
        card("FEDFUNDS", "联邦基金利率"),
    )
    return [item for item in results if item]


async def _macro_cards_optional() -> list[dict[str, Any]]:
    """首页宏观卡是可选模块：超时或缺失时留空，不产生页面告警。"""
    try:
        return await asyncio.wait_for(_macro_cards(), timeout=6)
    except Exception:
        return []


@router.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "starmap-us-terminal",
        "time": datetime.now(ET).isoformat(timespec="seconds"),
    }


@router.get("/health/sources")
async def source_health() -> dict[str, Any]:
    from server.data import hub

    return {
        "time": datetime.now(ET).isoformat(timespec="seconds"),
        "history": hub.stats(),
    }


@router.get("/market/status")
async def status() -> dict[str, Any]:
    return eastmoney.market_status()


@router.get("/market/earnings")
async def earnings(days: int = Query(7, ge=1, le=14)) -> dict[str, Any]:
    return {"items": await nasdaq.earnings_calendar(days), "source": "nasdaq"}


@router.get("/search")
async def search(q: str = Query(..., min_length=1, max_length=48), limit: int = Query(10, ge=1, le=20)) -> dict[str, Any]:
    chinese = bool(re.search(r"[\u4e00-\u9fff]", q))
    providers = (
        [eastmoney.search_us, yahoo.search]
        if chinese
        else [yahoo.search, eastmoney.search_us]
    )
    results: list[dict[str, Any]] = []
    for provider in providers:
        try:
            results = await provider(q, limit=limit)
        except Exception as exc:
            logger.info("search provider failed: %s", exc)
            results = []
        if results:
            break
    return {"query": q, "items": results}


async def _quotes_fast(symbols: list[str]) -> list[dict[str, Any]]:
    """腾讯实时报价优先，失败时回退东方财富。"""
    try:
        items = await asyncio.wait_for(
            tencent.batch_quotes(symbols, concurrency=2), timeout=6
        )
        if items:
            return items
    except Exception as exc:
        logger.info("fast quotes failed: %s", exc)
    return await eastmoney.quotes(symbols)


@router.get("/quotes")
async def quotes(symbols: str = Query(..., min_length=1)) -> dict[str, Any]:
    requested = [item.strip().upper() for item in symbols.split(",") if item.strip()]
    requested = list(dict.fromkeys(requested))[:24]
    if not requested:
        return {"items": [], "errors": []}
    results = await _quotes_fast(requested)
    universe_data = eastmoney.cached_universe(3000) or {"items": []}
    lookup = {item["symbol"]: item for item in universe_data.get("items") or []}
    items = []
    for item in results:
        snapshot = lookup.get(item["symbol"])
        if snapshot:
            for field in ("pe", "pb", "industry", "market_cap", "float_cap", "dividend_yield", "chg_ytd", "chg_60d"):
                if item.get(field) is None and snapshot.get(field) is not None:
                    item[field] = snapshot[field]
            item["industry"] = item.get("industry") or snapshot.get("industry")
        items.append(item)
    found = {item["symbol"] for item in items}
    return {
        "items": items,
        "errors": [
            {"symbol": symbol, "message": "未找到行情"} for symbol in requested if symbol not in found
        ],
    }
