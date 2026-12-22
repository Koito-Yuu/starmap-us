from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote as urlquote
from zoneinfo import ZoneInfo

from server.config import BROWSER_UA, CACHE_DIR
from server.data.cache import JsonCache
from server.data.http import UpstreamError, client_for

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
http = client_for("yahoo")
BASE = "https://query1.finance.yahoo.com"
ET = ZoneInfo("America/New_York")
INDEX_QUOTE_SYMBOLS = ("^VIX", "^VIX9D", "^VIX3M", "^VIX6M", "^VIX1Y", "^VVIX")
HEADERS = {
    "User-Agent": BROWSER_UA,
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://finance.yahoo.com/",
}


def _num(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def _date(timestamp: Any) -> str | None:
    try:
        value = int(timestamp)
    except (TypeError, ValueError):
        return None
    return datetime.fromtimestamp(value, tz=timezone.utc).date().isoformat()


def _query_symbol(symbol: str) -> str:
    """Yahoo 用连字符表示股份类别（BRK.A → BRK-B），其它代码保持不变。"""
    return symbol.strip().upper().replace(".", "-")


async def history(symbol: str, days: int = 260) -> list[dict[str, Any]]:
    """Daily bars from Yahoo's keyless v8 chart endpoint (adjusted OHLC)."""
    query = _query_symbol(symbol)
    if not query:
        raise UpstreamError("empty symbol")
    span = max(30, int(days))
    period2 = int(time.time())
    period1 = period2 - int(span * 1.45 * 86400)
    payload = await http.get_json(
        f"{BASE}/v8/finance/chart/{urlquote(query)}",
        params={
            "period1": period1,
            "period2": period2,
            "interval": "1d",
            "events": "div,splits",
            "includeAdjustedClose": "true",
        },
        headers=HEADERS,
        timeout=14,
    )
    if not isinstance(payload, dict):
        raise UpstreamError(f"yahoo chart returned no payload for {query}")
    chart = payload.get("chart") or {}
    error = chart.get("error")
    if error:
        raise UpstreamError(str(error.get("description") or error.get("code") or "yahoo error"))
    results = chart.get("result") or []
    if not results:
        raise UpstreamError(f"yahoo chart has no result for {query}")
    result = results[0]
    stamps = result.get("timestamp") or []
    quote = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    adj_block = ((result.get("indicators") or {}).get("adjclose") or [{}])[0]
    adj_values = adj_block.get("adjclose") or []
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []
    bars: list[dict[str, Any]] = []
    for index, stamp in enumerate(stamps):
        day = _date(stamp)
        close = _num(closes[index]) if index < len(closes) else None
        if not day or close is None or close <= 0:
            continue
        adj = _num(adj_values[index]) if index < len(adj_values) else None
        bar: dict[str, Any] = {
            "t": day,
            "o": _num(opens[index]) if index < len(opens) else close,
            "h": _num(highs[index]) if index < len(highs) else close,
            "l": _num(lows[index]) if index < len(lows) else close,
            "c": close,
            "v": _num(volumes[index]) if index < len(volumes) else None,
        }
        if adj:
            bar["a"] = round(adj, 6)
        if None in (bar["o"], bar["h"], bar["l"]):
            bar["o"], bar["h"], bar["l"] = bar["c"], bar["c"], bar["c"]
        bars.append(bar)
    bars.sort(key=lambda item: item["t"])
    if not bars:
        raise UpstreamError(f"yahoo chart returned no usable bars for {query}")
    return bars[-span:]


def _quote_from_meta(meta: dict[str, Any], symbol: str) -> dict[str, Any] | None:
    price = _num((meta or {}).get("regularMarketPrice"))
    previous = _num((meta or {}).get("previousClose")) or _num((meta or {}).get("chartPreviousClose"))
    if price is None or price <= 0:
        return None
    moment = None
    stamp = (meta or {}).get("regularMarketTime")
    if stamp is not None:
        try:
            moment = datetime.fromtimestamp(int(stamp), tz=ET)
        except (TypeError, ValueError, OSError):
            moment = None
    return {
        "symbol": symbol.lstrip("^"),
        "value": round(price, 2),
        "previous_close": round(previous, 2) if previous else None,
        "date": moment.date().isoformat() if moment else None,
        "as_of": moment.isoformat(timespec="minutes") if moment else None,
        "as_of_label": moment.strftime("%m-%d %H:%M ET") if moment else None,
        "delayed": True,
    }


async def fund_meta(symbol: str) -> dict[str, Any]:
    """A missing fund profile can only be replaced by an exact fund-type match."""
    query = symbol.strip().upper()

    async def factory() -> dict[str, Any]:
        payload = await http.get_json(
            f"{BASE}/v8/finance/chart/{urlquote(_query_symbol(query))}",
            params={"range": "5d", "interval": "1d"}, headers=HEADERS, timeout=6, retries=0,
        )
        results = ((payload or {}).get("chart") or {}).get("result") or []
        meta = (results[0].get("meta") or {}) if results else {}
        kind = meta.get("instrumentType")
        if (meta.get("symbol") != _query_symbol(query) or meta.get("currency") != "USD"
                or kind not in {"ETF", "MUTUALFUND"}):
            return {}
        return {
            "symbol": query, "name": meta.get("longName") or meta.get("shortName") or query,
            "price_kind": "market_price" if kind == "ETF" else "nav", "source": "yahoo",
        }

    return await cache.get(f"fund-meta:v1:{query}", 12 * 3600, factory)


async def index_quote(symbol: str) -> dict[str, Any] | None:
    """Yahoo 延迟指数报价；用于更新官方日收盘序列的最新点。"""
    query = symbol.strip()
    if not query:
        return None
    key = f"yahoo-index-quote:v1:{query}"

    async def factory() -> dict[str, Any] | None:
        payload = await http.get_json(
            f"{BASE}/v8/finance/chart/{urlquote(query)}",
            params={"interval": "1m", "range": "1d", "includePrePost": "false"},
            headers=HEADERS,
            timeout=10,
            optional=True,
        )
        results = ((payload or {}).get("chart") or {}).get("result") or []
        if not results:
            return None
        return _quote_from_meta(results[0].get("meta") or {}, query)

    return await cache.get(key, 45, factory, persist=False, allow_stale=False)


async def index_quotes(symbols: list[str] | tuple[str, ...] | None = None) -> dict[str, dict[str, Any]]:
    rows = await asyncio.gather(
        *(index_quote(symbol) for symbol in (symbols or INDEX_QUOTE_SYMBOLS))
    )
    return {row["symbol"]: row for row in rows if row}


async def search(query: str, limit: int = 10) -> list[dict[str, Any]]:
    text = (query or "").strip()
    if not text:
        return []
    key = f"yahoo-search:v1:{text.lower()}:{limit}"

    async def factory() -> list[dict[str, Any]]:
        payload = await http.get_json(
            f"{BASE}/v1/finance/search",
            params={
                "q": text,
                "quotesCount": max(limit, 6),
                "newsCount": 0,
                "enableFuzzyQuery": "true",
            },
            headers=HEADERS,
            timeout=10,
        )
        rows = payload.get("quotes") if isinstance(payload, dict) else None
        us_exchanges = {"NMS", "NYQ", "PCX", "ASE", "NGM", "NCM", "PNK", "NAS", "BATS"}
        results = []
        for row in rows or []:
            symbol = str(row.get("symbol") or "").strip().upper()
            if not symbol or row.get("isYahooFinance") is False:
                continue
            exchange_code = str(row.get("exchange") or "").strip().upper()
            if exchange_code and exchange_code not in us_exchanges:
                continue
            type_name = str(row.get("quoteType") or "").upper()
            if type_name and type_name not in {"EQUITY", "ETF", "MUTUALFUND"}:
                continue
            kind = "ETF" if type_name == "ETF" else "股票"
            results.append(
                {
                    "symbol": symbol,
                    "em_symbol": symbol.replace(".", "_"),
                    "name": str(row.get("longname") or row.get("shortname") or symbol),
                    "exchange": str(row.get("exchDisp") or row.get("exchange") or "US"),
                    "market": 0,
                    "secid": "",
                    "kind": kind,
                    "us_type": "5" if kind == "ETF" else "1",
                    "source": "yahoo",
                }
            )
        return results[:limit]

    return await cache.get_swr(key, 600, factory, persist=False, max_stale=3600)
