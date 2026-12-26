from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query
from fastapi.params import Query as QueryParam

from server.config import CACHE_DIR
from server.data import (
    analysis,
    eastmoney,
    edgar,
    flows,
    fred,
    hub,
    insiders,
    nasdaq,
    sec,
    stock_research,
)
from server.data.cache import shared_cache
from server.data.clock import live_ttl

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/stocks", tags=["stocks"])
cache = shared_cache(CACHE_DIR)
ET = ZoneInfo("America/New_York")


class _InvalidIndicatorParams(HTTPException, ValueError):
    """Invalid chart params: a 400 response and a ValueError for direct callers."""

    def __init__(self, detail: str):
        HTTPException.__init__(self, status_code=400, detail=detail)
        ValueError.__init__(self, detail)


def _parse_chart_params(raw: str | None) -> dict[str, Any] | None:
    if isinstance(raw, QueryParam):  # Direct calls see the FastAPI default object.
        raw = raw.default
    if raw is None:
        return None
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError) as exc:
        raise _InvalidIndicatorParams("params 必须是合法 JSON 对象") from exc
    if not isinstance(parsed, dict):
        raise _InvalidIndicatorParams("params 必须是合法 JSON 对象")
    return parsed


async def _optional(
    coro,
    default: Any,
    label: str,
    warnings: list[str],
    timeout: float = 6.0,
) -> Any:
    try:
        return await asyncio.wait_for(coro, timeout=timeout)
    except asyncio.TimeoutError:
        logger.warning("%s timed out after %.1fs", label, timeout)
        warnings.append(f"{label} 响应超时")
        return default
    except Exception as exc:
        logger.warning("%s failed: %s", label, exc)
        warnings.append(f"{label} 暂不可用")
        return default


def _merge_snapshot(quote: dict[str, Any], snapshot: dict[str, Any] | None) -> None:
    if not snapshot:
        return
    for field in (
        "pe",
        "pb",
        "industry",
        "float_cap",
        "dividend_yield",
        "chg_60d",
        "chg_ytd",
        "market_cap",
        "week52_high",
        "week52_low",
    ):
        if quote.get(field) is None and snapshot.get(field) is not None:
            quote[field] = snapshot[field]


def _peer_rows(universe_items: list[dict[str, Any]], industry: str, symbol: str) -> list[dict[str, Any]]:
    peers = analysis.pick_peers(universe_items, industry, symbol, limit=10)
    return [
        {
            "symbol": item["symbol"],
            "name": item["name"],
            "price": item.get("price"),
            "change_pct": item.get("change_pct"),
            "pe": item.get("pe"),
            "pb": item.get("pb"),
            "market_cap": item.get("market_cap"),
            "chg_ytd": item.get("chg_ytd"),
        }
        for item in peers
    ]


def _prepare_chart_payload(
    payload: dict[str, Any],
    params: dict[str, Any] | None = None,
    spy_bars: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    result = dict(payload)
    warmup_bars = result.pop("warmup_bars", None) or []
    bars = result.get("bars") or []
    history = warmup_bars + bars
    warmup_count = len(warmup_bars)

    def trim(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: trim(item) for key, item in value.items()}
        if isinstance(value, list) and len(value) == len(history):
            return value[warmup_count:]
        return value

    result["indicators"] = trim(analysis.indicator_series(history, params, spy_bars=spy_bars))
    result["indicator_params"] = analysis.normalize_indicator_params(params)
    result["warmup_count"] = warmup_count
    return result


async def _spy_bars(days: int = 620) -> list[dict[str, Any]]:
    try:
        res = await asyncio.wait_for(hub.daily_history("SPY", days, ttl=1800), timeout=4.0)
        return (res or {}).get("bars") or []
    except Exception:
        return []


def _cached_rf_10y() -> float:
    try:
        macro_cached = fred.cached_overview()
        if isinstance(macro_cached, dict):
            val = (macro_cached.get("real_rates") or {}).get("nominal10")
            if val is not None and 0.5 <= float(val) <= 12.0:
                return float(val)
    except Exception:
        pass
    return stock_research.DEFAULT_RF_PCT


async def _overview_base(symbol: str) -> dict[str, Any]:
    """Single-wave parallel stock overview builder with SWR caching and fast fallbacks."""
    key = f"stocks:overview-base:v2:{symbol}"

    async def factory() -> dict[str, Any]:
        warnings: list[str] = []
        (
            quote_res,
            profile,
            financials,
            chart_raw,
            spy_bars,
            analyst,
            dividend,
            surprises,
            filings,
            news,
            universe_data,
        ) = await asyncio.gather(
            _optional(eastmoney.quote(symbol), None, "实时报价", warnings, timeout=6.0),
            _optional(eastmoney.profile(symbol), None, "公司资料", warnings, timeout=5.0),
            _optional(eastmoney.financials(symbol), {"annual": [], "quarterly": []}, "财务数据", warnings, timeout=5.5),
            _optional(
                eastmoney.candles(symbol, "1Y", warmup=320),
                {"range": "1Y", "intraday": False, "bars": [], "source": None, "degraded": False, "note": None},
                "历史行情",
                warnings,
                timeout=8.0,
            ),
            _spy_bars(620),
            _optional(nasdaq.analyst(symbol), None, "分析师评级", warnings, timeout=3.5),
            _optional(nasdaq.dividends(symbol), None, "股息数据", warnings, timeout=3.5),
            _optional(nasdaq.earnings_surprise(symbol), [], "盈利惊喜", warnings, timeout=3.5),
            _optional(sec.filings(symbol, limit=12), {"items": []}, "SEC 申报", warnings, timeout=6.0),
            _optional(eastmoney.stock_news(symbol, limit=10), [], "个股新闻", warnings, timeout=4.5),
            _optional(eastmoney.universe(3000), {"items": []}, "全市场快照", warnings, timeout=6.0),
        )

        universe_items = universe_data.get("items") or []
        by_symbol = {item.get("symbol"): item for item in universe_items if item.get("symbol")}
        snapshot = by_symbol.get(symbol)
        quote = dict(quote_res) if isinstance(quote_res, dict) else (dict(snapshot) if snapshot else {})
        if not quote:
            bars_fb = (chart_raw or {}).get("bars") or []
            if not bars_fb:
                raise eastmoney.SymbolNotFound(f"未找到美股代码 {symbol}")
            quote = {
                "symbol": symbol,
                "name": (profile or {}).get("name_en") or symbol,
                "price": bars_fb[-1].get("c"),
                "exchange": "US",
                "kind": "股票",
            }
        quote.setdefault("symbol", symbol)
        _merge_snapshot(quote, snapshot)
        if not quote.get("industry") and profile:
            quote["industry"] = profile.get("industry") or ""
        bars = (chart_raw or {}).get("bars") or []
        score = analysis.score_stock(quote, financials, bars, universe_items, dividend=dividend)
        peers = _peer_rows(universe_items, quote.get("industry") or "", quote["symbol"])
        return {
            "symbol": quote["symbol"],
            "name": quote.get("name"),
            "quote": quote,
            "profile": profile,
            "financials": financials,
            "analyst": analyst,
            "dividends": dividend,
            "earnings_surprise": surprises,
            "score": score,
            "peers": peers,
            "news": news,
            "filings": filings,
            "chart_raw": chart_raw or {},
            "spy_bars": spy_bars,
            "warnings": warnings,
            "as_of": datetime.now(ET).isoformat(timespec="seconds"),
            "sources": ["eastmoney", "sec_edgar", "nasdaq"],
        }

    return await cache.get_swr(key, live_ttl(60, 600), factory, persist=True, max_stale=1800)


@router.get("/{symbol}/overview")
async def overview(symbol: str, params: str | None = Query(None)) -> dict[str, Any]:
    indicator_params = _parse_chart_params(params)
    code = symbol.strip().upper()[:16]
    base = await _overview_base(code)
    chart_raw = base.get("chart_raw") or {}
    bars = chart_raw.get("bars") or []
    return {
        "symbol": base["symbol"],
        "name": base.get("name"),
        "quote": base.get("quote") or {},
        "profile": base.get("profile"),
        "financials": base.get("financials") or {"annual": [], "quarterly": []},
        "analyst": base.get("analyst"),
        "dividends": base.get("dividends"),
        "earnings_surprise": base.get("earnings_surprise") or [],
        "score": base.get("score") or {},
        "peers": base.get("peers") or [],
        "news": base.get("news") or [],
        "filings": base.get("filings") or {"items": []},
        "chart": _prepare_chart_payload(chart_raw, indicator_params, spy_bars=base.get("spy_bars")),
        "indicator_params": analysis.normalize_indicator_params(indicator_params),
        "chart_meta": {
            "range": chart_raw.get("range"),
            "bars": len(bars),
            "intraday": chart_raw.get("intraday"),
        },
        "warnings": base.get("warnings") or [],
        "as_of": base.get("as_of"),
        "sources": base.get("sources") or ["eastmoney", "sec_edgar", "nasdaq"],
    }


@router.get("/{symbol}/research")
async def research_framework(symbol: str) -> dict[str, Any]:
    """Institutional & academic 6-pillar equity research framework (SWR cached)."""
    code = symbol.strip().upper()[:16]
    key = f"stocks:research:v3:{code}"

    async def factory() -> dict[str, Any]:
        warnings: list[str] = []
        base, hist_res, spy_bars, sec_payload = await asyncio.gather(
            _overview_base(code),
            _optional(hub.daily_history(code, 1300, ttl=1800), {"bars": []}, "历史行情", warnings, timeout=8.0),
            _spy_bars(520),
            _optional(edgar.statements(code), {"available": False}, "SEC 财报", warnings, timeout=15.0),
        )
        quote = base.get("quote") or {}
        bars = (hist_res or {}).get("bars") or (base.get("chart_raw") or {}).get("bars") or []
        report = stock_research.build_research(
            symbol=code,
            quote=quote,
            sec_payload=sec_payload,
            bars=bars,
            spy_bars=spy_bars,
            score=base.get("score"),
            rf_pct=_cached_rf_10y(),
        )
        report["warnings"] = warnings
        report["as_of"] = datetime.now(ET).isoformat(timespec="seconds")
        return report

    return await cache.get_swr(key, live_ttl(300, 6 * 3600), factory, persist=True, max_stale=24 * 3600)


@router.get("/{symbol}/positioning")
async def positioning(symbol: str) -> dict[str, Any]:
    """Smart-money & market positioning: Form 4 insiders, Cboe options IV/skew, short interest, capital flow."""
    code = symbol.strip().upper()[:16]
    key = f"stocks:positioning:v2:{code}"

    async def factory() -> dict[str, Any]:
        warnings: list[str] = []
        quote_res = await _optional(eastmoney.quote(code), {}, "实时报价", warnings, timeout=4.0)
        price = (quote_res or {}).get("price")
        insider_res, options_res, short_res, flow_res = await asyncio.gather(
            _optional(insiders.insider_activity(code, months=12, price=price), None, "内部人交易", warnings, timeout=10.0),
            _optional(flows.options_snapshot(code), None, "期权隐含波动", warnings, timeout=8.0),
            _optional(flows.short_interest(code), None, "空头兴趣", warnings, timeout=3.5),
            _optional(flows.capital_flow(code, limit=60), None, "主力资金流", warnings, timeout=5.0),
        )
        return {
            "symbol": code,
            "insiders": insider_res,
            "options": options_res,
            "short_interest": short_res,
            "capital_flow": flow_res,
            "warnings": warnings,
            "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        }

    return await cache.get_swr(key, live_ttl(300, 3600), factory, persist=True, max_stale=12 * 3600)


@router.get("/{symbol}/chart")
async def chart(
    symbol: str,
    range: str = Query("1Y"),
    params: str | None = Query(None),
) -> dict[str, Any]:
    indicator_params = _parse_chart_params(params)
    code = symbol.strip().upper()[:16]
    intraday = range.upper() in {"1D", "5D"}
    days_for_spy = 1500 if range.upper() in {"3Y", "5Y", "MAX"} else 620
    if intraday:
        payload = await asyncio.wait_for(eastmoney.candles(code, range, warmup=320), timeout=12)
        return _prepare_chart_payload(payload, indicator_params)
    payload, spy_bars = await asyncio.gather(
        asyncio.wait_for(eastmoney.candles(code, range, warmup=320), timeout=12),
        _spy_bars(days_for_spy),
    )
    return _prepare_chart_payload(payload, indicator_params, spy_bars=spy_bars)


@router.get("/{symbol}/financials")
async def financials(symbol: str) -> dict[str, Any]:
    return await eastmoney.financials(symbol)


@router.get("/{symbol}/cashflow")
async def cashflow(symbol: str) -> dict[str, Any]:
    return await edgar.cashflow(symbol)


@router.get("/{symbol}/statements")
async def statements(symbol: str) -> dict[str, Any]:
    code = symbol.strip().upper()[:16]
    quote_res, universe_res = await asyncio.gather(
        _optional(eastmoney.quote(code), {}, "实时报价", [], timeout=4.0),
        _optional(eastmoney.universe(3000), {"items": []}, "全市场快照", [], timeout=4.0),
    )
    snap = next((item for item in (universe_res.get("items") or []) if item.get("symbol") == code), None)
    industry = (quote_res or {}).get("industry") or (snap or {}).get("industry") or ""
    return await edgar.statements(code, industry=industry)


@router.get("/{symbol}/mda")
async def mda(symbol: str) -> dict[str, Any]:
    return await edgar.mda(symbol)


@router.get("/{symbol}/filings")
async def filings(symbol: str, limit: int = Query(15, ge=1, le=40)) -> dict[str, Any]:
    return await sec.filings(symbol, limit=limit)


@router.get("/{symbol}/news")
async def news(symbol: str, limit: int = Query(12, ge=1, le=30)) -> dict[str, Any]:
    return {"symbol": symbol.upper(), "items": await eastmoney.stock_news(symbol, limit=limit), "source": "eastmoney"}


@router.get("/{symbol}/quote")
async def quote(symbol: str) -> dict[str, Any]:
    return await eastmoney.quote(symbol)
