from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from datetime import datetime, timedelta
from typing import Any, Awaitable, Callable
from weakref import WeakValueDictionary

from server.config import CACHE_DIR
from server.data import eastmoney, nasdaq, tencent, yahoo
from server.data.barstore import BarStore
from server.data.clock import ET, is_market_open, is_trading_day

logger = logging.getLogger(__name__)
STORE = BarStore(CACHE_DIR / "bars.db")
_SEM = asyncio.Semaphore(10)
_LOCKS: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
_FAILS: dict[str, list[float]] = {}
_COOLDOWN: dict[str, float] = {}
_REFRESHING: set[str] = set()
_REFRESH_TASKS: set[asyncio.Task] = set()
_FAIL_LIMIT = 3
_FAIL_WINDOW = 60.0
_BASE_COOLDOWN = 90.0
_MAX_COOLDOWN = 1800.0
_COOLDOWN_STEP: dict[str, float] = {}
_SPLIT_RATIOS = (1.5, 2.0, 3.0, 4.0, 5.0, 10.0)
_SPLIT_RATIO_TOLERANCE = 0.02
_RACE_DEADLINE = 8.0
_QUOTE_DATE_RE = re.compile(r"(20\d{2})[-/]?(\d{2})[-/]?(\d{2})")


def _source_available(name: str) -> bool:
    return time.time() >= _COOLDOWN.get(name, 0)


def _mark_failure(name: str, *, hard: bool = False) -> None:
    now = time.time()
    recent = [stamp for stamp in _FAILS.get(name, []) if now - stamp <= _FAIL_WINDOW]
    recent.append(now)
    _FAILS[name] = recent
    if hard:
        # 403 / 404 这类确定性拒绝不会自愈，直接长时间熔断。
        _COOLDOWN[name] = now + _MAX_COOLDOWN
        logger.info("source %s rejected upstream; cooling down %.0fs", name, _MAX_COOLDOWN)
        return
    if len(recent) >= _FAIL_LIMIT:
        current = _COOLDOWN_STEP.get(name, _BASE_COOLDOWN)
        _COOLDOWN_STEP[name] = min(_MAX_COOLDOWN, current * 2)
        _COOLDOWN[name] = now + current
        logger.info("source %s circuit open for %.0fs", name, current)


def _mark_success(name: str) -> None:
    _FAILS.pop(name, None)
    _COOLDOWN.pop(name, None)
    _COOLDOWN_STEP.pop(name, None)


def _normalize_bars(bars: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Scale raw OHLC by the adjusted close ratio so split/dividend gaps disappear."""
    result = []
    for bar in bars or []:
        day = str(bar.get("t") or "")[:10]
        close = bar.get("c")
        if not day or close is None:
            continue
        try:
            close_value = float(close)
        except (TypeError, ValueError):
            continue
        if close_value <= 0:
            continue
        adjusted = bar.get("a")
        ratio = 1.0
        if adjusted is not None:
            try:
                adjusted_value = float(adjusted)
            except (TypeError, ValueError):
                adjusted_value = 0
            if adjusted_value > 0:
                ratio = adjusted_value / close_value
                close_value = adjusted_value
        item = {"t": day, "c": round(close_value, 6)}
        for key in ("o", "h", "l"):
            value = bar.get(key)
            if value is None:
                item[key] = item["c"]
                continue
            try:
                item[key] = round(float(value) * ratio, 6)
            except (TypeError, ValueError):
                item[key] = item["c"]
        if bar.get("v") is not None:
            item["v"] = bar.get("v")
        if adjusted is not None:
            item["a"] = item["c"]
        result.append(item)
    result.sort(key=lambda row: row["t"])
    return result


def _positive_float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 and math.isfinite(number) else None


def _has_latest_split_gap(bars: list[dict[str, Any]]) -> bool:
    if len(bars) < 2:
        return False
    previous = _positive_float(bars[-2].get("c"))
    latest = _positive_float(bars[-1].get("c"))
    if previous is None or latest is None:
        return False
    change = latest / previous
    return change >= 1.8 or change <= 0.55


def _matching_split_ratio(previous_close: Any, quoted_previous_close: Any) -> float | None:
    previous = _positive_float(previous_close)
    quoted = _positive_float(quoted_previous_close)
    if previous is None or quoted is None:
        return None
    implied = quoted / previous
    candidates = _SPLIT_RATIOS + tuple(1 / ratio for ratio in _SPLIT_RATIOS)
    ratio = min(candidates, key=lambda candidate: abs(implied - candidate) / candidate)
    if abs(implied - ratio) / ratio > _SPLIT_RATIO_TOLERANCE:
        return None
    return ratio


def _scale_split_history(
    bars: list[dict[str, Any]], ratio: float
) -> list[dict[str, Any]]:
    """Scale prices before the latest bar; volume remains on its original basis."""
    repaired = [dict(bar) for bar in bars]
    for item in repaired[:-1]:
        for key in ("o", "h", "l", "c", "a"):
            value = item.get(key)
            if value is not None:
                item[key] = round(float(value) * ratio, 6)
        if item.get("a") is None:
            item["a"] = item["c"]
    return repaired


def _quote_day(quote: dict[str, Any]) -> str | None:
    match = _QUOTE_DATE_RE.search(str(quote.get("updated_at") or ""))
    if not match:
        return None
    return "-".join(match.groups())


def _repair_bars_with_quote(
    bars: list[dict[str, Any]], quote: dict[str, Any]
) -> tuple[list[dict[str, Any]], float | None]:
    if len(bars) < 2 or _quote_day(quote) != str(bars[-1].get("t") or "")[:10]:
        return bars, None
    ratio = _matching_split_ratio(bars[-2].get("c"), quote.get("prev_close"))
    if ratio is None:
        return bars, None
    return _scale_split_history(bars, ratio), ratio


async def _repair_latest_split(
    code: str, bars: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], bool]:
    if not _has_latest_split_gap(bars):
        return bars, False
    try:
        quotes = await tencent.batch_quotes([code])
    except Exception as exc:
        logger.warning("split repair quote failed for %s: %s", code, exc)
        return bars, False
    quote = next(
        (
            item
            for item in quotes
            if str(item.get("symbol") or code).strip().upper() == code
        ),
        None,
    )
    if quote is None:
        logger.warning("split repair quote unavailable for %s; keeping original bars", code)
        return bars, False
    repaired, ratio = _repair_bars_with_quote(bars, quote)
    if ratio is None:
        logger.info("latest price gap for %s was not confirmed as a split", code)
        return bars, False
    logger.info("repaired latest split gap for %s with price ratio %.8g", code, ratio)
    return repaired, True


def _valid(bars: list[dict[str, Any]], days: int) -> bool:
    return len(bars) >= min(max(days // 6, 12), 40)


async def _guarded(name: str, coro: Awaitable) -> list[dict[str, Any]]:
    async with _SEM:
        try:
            bars = await coro
        except Exception as exc:
            detail = str(exc)
            # 404 是单标的缺失，不代表数据源故障，也不应触发源级熔断。
            if "HTTP 404" not in detail:
                _mark_failure(name, hard="HTTP 403" in detail)
            raise exc
    _mark_success(name)
    return bars


async def _fetch_race(symbol: str, days: int) -> tuple[str, list[dict[str, Any]]] | None:
    candidates: list[tuple[str, Callable[[], Awaitable[list[dict[str, Any]]]]]] = []
    if _source_available("yahoo"):
        candidates.append(
            ("yahoo", lambda: _guarded("yahoo", yahoo.history(symbol, days)))
        )
    if _source_available("nasdaq"):
        # Nasdaq takes a calendar start date; ask for extra calendar days so the
        # result still covers the requested number of trading bars.
        candidates.append(
            (
                "nasdaq",
                lambda: _guarded("nasdaq", nasdaq.historical(symbol, int(days * 1.6))),
            )
        )
    if _source_available("eastmoney"):
        candidates.append(
            (
                "eastmoney",
                lambda: _guarded("eastmoney", eastmoney.kline_history(symbol, days)),
            )
        )
    if not candidates:
        return None
    tasks = {asyncio.create_task(factory()): name for name, factory in candidates}
    winner: tuple[str, list[dict[str, Any]]] | None = None
    deadline = time.monotonic() + _RACE_DEADLINE
    try:
        while tasks:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            done, _ = await asyncio.wait(
                tasks, timeout=remaining, return_when=asyncio.FIRST_COMPLETED
            )
            if not done:
                break
            for task in done:
                name = tasks.pop(task, "")
                try:
                    bars = task.result()
                except Exception as exc:
                    logger.info("%s history failed for %s: %s", name, symbol, exc)
                    continue
                clean = _normalize_bars(bars)
                if clean and _valid(clean, days):
                    if winner is None:
                        winner = (name, clean)
                else:
                    logger.info(
                        "%s history too short for %s (%s bars)",
                        name,
                        symbol,
                        len(clean),
                    )
            if winner:
                break
    finally:
        pending = list(tasks)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    return winner


def _sufficient(
    stored: list[dict[str, Any]], meta: dict[str, Any] | None, days: int
) -> bool:
    if not stored or not meta:
        return False
    return (
        int(meta.get("requested") or 0) >= days
        and len(stored) >= min(days, 40)
    )


def _history_ttl(now: datetime | None = None) -> float:
    """Invalidate a pre-close daily snapshot at 16:00 ET even if the normal TTL is longer."""
    moment = now.astimezone(ET) if now else datetime.now(ET)
    if is_market_open(moment):
        return 300.0
    close = moment.replace(hour=16, minute=0, second=0, microsecond=0)
    if moment < close:
        close -= timedelta(days=1)
    if is_trading_day(close):
        return min(12 * 3600.0, (moment - close).total_seconds())
    return 12 * 3600.0


def _history_payload(
    code: str,
    bars: list[dict[str, Any]],
    meta: dict[str, Any] | None,
    *,
    cached: bool,
    stale: bool,
    refreshing: bool = False,
    basis: str | None = None,
) -> dict[str, Any]:
    return {
        "symbol": code,
        "bars": bars,
        "source": (meta or {}).get("source") or "store",
        "cached": cached,
        "fetched_at": (meta or {}).get("fetched_at"),
        "stale": stale,
        "refreshing": refreshing,
        "basis": basis or (meta or {}).get("basis") or "adjusted",
    }


def _schedule_refresh(code: str, days: int) -> bool:
    """后台刷新过期日线；同一标的只允许一个在途刷新任务。"""
    if code in _REFRESHING:
        return True
    _REFRESHING.add(code)
    task = asyncio.create_task(_refresh_history(code, days))
    _REFRESH_TASKS.add(task)
    task.add_done_callback(_REFRESH_TASKS.discard)
    return True


async def _refresh_history(code: str, days: int) -> None:
    try:
        lock = _LOCKS.setdefault(code, asyncio.Lock())
        async with lock:
            meta = await STORE.meta(code)
            fetched_at = float((meta or {}).get("fetched_at") or 0)
            if (
                time.time() - fetched_at <= _history_ttl()
                and int((meta or {}).get("requested") or 0) >= days
            ):
                return
            winner = await _fetch_race(code, days)
            if not winner:
                return
            name, bars = winner
            bars, _ = await _repair_latest_split(code, bars[-days:])
            await STORE.write(code, bars, name, days)
            logger.info("background history refresh completed for %s via %s", code, name)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.info("background history refresh failed for %s", code, exc_info=True)
    finally:
        _REFRESHING.discard(code)


async def daily_history(
    symbol: str,
    days: int = 260,
    *,
    ttl: float | None = None,
    allow_stale: bool = True,
    wait_refresh: bool = False,
) -> dict[str, Any]:
    """Prefer fresh bars. The closing brief waits for refresh before accepting a stale fallback."""
    code = (symbol or "").strip().upper()
    days = max(30, min(int(days), 3000))
    if not code:
        raise ValueError("empty symbol")
    window = _history_ttl() if ttl is None else ttl

    stored, meta = await STORE.snapshot(code, limit=days)
    now = time.time()
    fetched_at = float((meta or {}).get("fetched_at") or 0)

    if _sufficient(stored, meta, days):
        if now - fetched_at <= window:
            bars, repaired = await _repair_latest_split(code, stored[-days:])
            if repaired:
                await STORE.write(code, bars, meta.get("source") or "store", days)
            return _history_payload(
                code,
                bars,
                meta,
                cached=True,
                stale=False,
                basis="adjusted" if repaired else None,
            )
        if allow_stale and not wait_refresh:
            _schedule_refresh(code, days)
            return _history_payload(
                code, stored[-days:], meta, cached=True, stale=True, refreshing=True
            )

    lock = _LOCKS.setdefault(code, asyncio.Lock())
    async with lock:
        stored, meta = await STORE.snapshot(code, limit=days)
        now = time.time()
        fetched_at = float((meta or {}).get("fetched_at") or 0)
        if _sufficient(stored, meta, days) and now - fetched_at <= window:
            bars, repaired = await _repair_latest_split(code, stored[-days:])
            if repaired:
                await STORE.write(code, bars, meta.get("source") or "store", days)
            return _history_payload(
                code,
                bars,
                meta,
                cached=True,
                stale=False,
                basis="adjusted" if repaired else None,
            )

        winner = await _fetch_race(code, days)
        if winner:
            name, bars = winner
            bars, repaired = await _repair_latest_split(code, bars[-days:])
            await STORE.write(code, bars, name, days)
            if repaired:
                basis = "adjusted"
            elif name == "eastmoney":
                basis = "forward_adjusted"
            else:
                basis = (
                    "adjusted"
                    if any(bar.get("a") is not None for bar in bars)
                    else "raw"
                )
            return {
                "symbol": code,
                "bars": bars,
                "source": name,
                "cached": False,
                "fetched_at": time.time(),
                "stale": False,
                "refreshing": False,
                "basis": basis,
            }

        if allow_stale and stored:
            logger.warning("all history sources failed for %s; serving stale store", code)
            return _history_payload(
                code,
                stored[-days:],
                meta,
                cached=True,
                stale=True,
                refreshing=code in _REFRESHING,
            )
        raise ValueError(f"no daily history available for {code}")


async def store_bars(symbol: str, bars: list[dict[str, Any]], source: str) -> None:
    if bars:
        await STORE.write(symbol, _normalize_bars(bars), source)


async def close() -> None:
    tasks = list(_REFRESH_TASKS)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.to_thread(STORE.close)


def stats() -> dict[str, Any]:
    now = time.time()
    return {
        "store": str(STORE.path),
        "sources": ["yahoo", "nasdaq", "eastmoney"],
        "cooldowns": {
            name: round(until - now, 1)
            for name, until in _COOLDOWN.items()
            if until > now
        },
        "failing": {
            name: len([stamp for stamp in stamps if now - stamp <= _FAIL_WINDOW])
            for name, stamps in _FAILS.items()
            if stamps
        },
        "refreshing": sorted(_REFRESHING),
    }
