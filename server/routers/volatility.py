from __future__ import annotations

import asyncio
import math
import statistics
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
from fastapi import APIRouter

from server.config import CACHE_DIR
from server.data import cboe, hub, yahoo
from server.data.cache import JsonCache
from server.data.clock import live_ttl

router = APIRouter(prefix="/api/volatility", tags=["volatility"])
cache = JsonCache(CACHE_DIR)
ET = ZoneInfo("America/New_York")

TERM_LABELS = (
    ("VIX9D", "9 日", 9),
    ("VIX", "30 日", 30),
    ("VIX3M", "3 个月", 93),
    ("VIX6M", "6 个月", 184),
    ("VIX1Y", "1 年", 366),
)
CURVE_MAX_AGE_DAYS = 7


def _closes(bars: list[dict[str, Any]]) -> dict[str, float]:
    result = {}
    for bar in bars:
        close = bar.get("c")
        try:
            value = float(close)
        except (TypeError, ValueError):
            continue
        if value > 0:
            result[str(bar.get("t"))[:10]] = value
    return result


def _at_observation(values: dict[str, float], day: str) -> tuple[float, str] | None:
    earlier = [key for key in values if key <= day]
    if not earlier:
        return None
    actual_day = max(earlier)
    return values[actual_day], actual_day


def _percentile(values: list[float], current: float | None) -> float | None:
    clean = sorted(value for value in values if value is not None and math.isfinite(value))
    if not clean or current is None:
        return None
    below = sum(1 for value in clean if value <= current)
    return round(below / len(clean) * 100, 1)


def _mean(values: list[float]) -> float | None:
    clean = [value for value in values if value is not None]
    return round(sum(clean) / len(clean), 2) if clean else None


def _points(values: dict[str, float], limit: int | None = None) -> list[dict[str, Any]]:
    dates = sorted(values)
    if limit:
        dates = dates[-limit:]
    return [{"d": day, "v": round(values[day], 2)} for day in dates]


def _live_maps(
    maps: dict[str, dict[str, float]], live: dict[str, dict[str, Any]]
) -> dict[str, dict[str, float]]:
    """把延迟报价并入日收盘序列；仅在报价日期不早于最后收盘时覆盖。"""
    merged: dict[str, dict[str, float]] = {}
    for key, values in maps.items():
        copy = dict(values)
        quote = (live or {}).get(key) or {}
        day = quote.get("date")
        value = quote.get("value")
        if day and value is not None:
            last = max(copy) if copy else None
            if last is None or day >= last:
                copy[day] = float(value)
        merged[key] = copy
    return merged


def _curve_value(curve: list[dict[str, Any]], days: int) -> float | None:
    return next((item.get("value") for item in curve if item.get("days") == days), None)


def _prior_value(values: dict[str, float], as_of: str, days_back: int) -> float | None:
    target = (datetime.strptime(as_of, "%Y-%m-%d").date() - timedelta(days=days_back)).isoformat()
    earlier = [day for day in values if day <= target]
    return values[max(earlier)] if earlier else None


def _safe(coro, default):
    async def run():
        try:
            return await coro
        except Exception:
            return default

    return run()


def _curve(
    day: str,
    maps: dict[str, dict[str, float]],
    max_age_days: int = CURVE_MAX_AGE_DAYS,
) -> list[dict[str, Any]]:
    target = datetime.strptime(day, "%Y-%m-%d").date()
    result = []
    for key, label, days in TERM_LABELS:
        observation = _at_observation(maps.get(key, {}), day)
        as_of = observation[1] if observation else None
        value = None
        if observation:
            observed = datetime.strptime(as_of, "%Y-%m-%d").date()
            if (target - observed).days <= max_age_days:
                value = observation[0]
        result.append({"name": label, "days": days, "value": value, "as_of": as_of})
    return result


def _average_curve(
    dates: list[str], maps: dict[str, dict[str, float]]
) -> list[dict[str, Any]]:
    period = dates[-252:]
    start = period[0] if period else None
    end = period[-1] if period else None
    result = []
    for key, label, days in TERM_LABELS:
        observations = [
            (day, value)
            for day, value in maps.get(key, {}).items()
            if start is not None and end is not None and start <= day <= end
        ]
        result.append(
            {
                "name": label,
                "days": days,
                "value": _mean([value for _, value in observations]),
                "as_of": max((day for day, _ in observations), default=None),
                "observations": len(observations),
            }
        )
    return result


def _term_state(ratio: float | None) -> str:
    if ratio is None:
        return "unknown"
    if ratio >= 1.111:
        return "steep_contango"
    if ratio >= 1.0:
        return "contango"
    return "backwardation"


def _realized_volatility(bars: list[dict[str, Any]], window: int = 21) -> dict[str, float]:
    rows = [
        (str(bar.get("t"))[:10], float(bar["c"]))
        for bar in bars
        if bar.get("c") is not None
    ]
    rows.sort(key=lambda item: item[0])
    if len(rows) <= window:
        return {}
    closes = [item[1] for item in rows]
    returns = [math.log(closes[index] / closes[index - 1]) for index in range(1, len(closes))]
    output = {}
    for index in range(window, len(returns) + 1):
        chunk = returns[index - window : index]
        if len(chunk) < window:
            continue
        deviation = float(np.std(chunk, ddof=1))
        output[rows[index][0]] = round(deviation * math.sqrt(252) * 100, 2)
    return output


def _episodes(bars: list[dict[str, Any]], threshold: float = 20, lookback: int = 504) -> list[dict[str, Any]]:
    rows = bars[-lookback:]
    episodes = []
    current = None
    previous = None
    for bar in rows:
        day = str(bar["t"])
        value = float(bar["c"])
        if value > threshold:
            if current is None:
                current = {
                    "start": day,
                    "end": day,
                    "days": 1,
                    "peak": value,
                    "peak_date": day,
                    "max_jump": None,
                    "first": value,
                }
            else:
                current["end"] = day
                current["days"] += 1
                if value > current["peak"]:
                    current["peak"] = value
                    current["peak_date"] = day
            if previous is not None and previous > 0:
                jump = (value / previous - 1) * 100
                current["max_jump"] = max(current["max_jump"] or jump, jump)
        elif current is not None:
            episodes.append(current)
            current = None
        previous = value
    if current is not None:
        episodes.append(current)
    cleaned = [
        {
            "start": item["start"],
            "end": item["end"],
            "days": item["days"],
            "peak": round(item["peak"], 2),
            "peak_date": item["peak_date"],
            "max_jump": round(item["max_jump"], 2) if item["max_jump"] is not None else None,
        }
        for item in episodes
    ]
    return list(reversed(cleaned))[:6]


def _regime(vix: float | None, ratio: float | None, term_state: str) -> dict[str, Any]:
    if vix is None:
        return {"label": "数据不足", "tone": "neutral", "note": "CBOE 数据暂未返回。"}
    if vix >= 30 or term_state == "backwardation":
        return {
            "label": "压力 / 倒挂",
            "tone": "neg",
            "note": "VIX 处于 30 以上或期限结构倒挂，通常对应风险偏好收缩。",
        }
    if vix >= 20:
        return {
            "label": "波动抬升",
            "tone": "warn",
            "note": "VIX 位于 20–30 的抬升区间，远端曲线仍可判断压力是否扩散。",
        }
    if vix < 12:
        return {
            "label": "低波动",
            "tone": "neutral",
            "note": "VIX 低于 12，隐含波动率处于低位；该水平本身不代表市场情绪或未来走势。",
        }
    return {
        "label": "常态波动",
        "tone": "pos" if term_state in {"contango", "steep_contango"} else "neutral",
        "note": "VIX 位于 12–20 的常态区间，期限结构未出现倒挂。",
    }


async def _live_quotes() -> dict[str, dict[str, Any]]:
    return await yahoo.index_quotes()


async def _build() -> dict[str, Any]:
    (
        vix_bars,
        vix9d_bars,
        vix3m_bars,
        vix6m_bars,
        vix1y_bars,
        vvix_bars,
        spy,
        live,
    ) = await asyncio.gather(
        _safe(cboe.history("VIX", 1300), []),
        _safe(cboe.history("VIX9D", 1300), []),
        _safe(cboe.history("VIX3M", 1300), []),
        _safe(cboe.history("VIX6M", 1300), []),
        _safe(cboe.history("VIX1Y", 1300), []),
        _safe(cboe.history("VVIX", 1300), []),
        _safe(hub.daily_history("SPY", 1400, ttl=600), {"bars": []}),
        _safe(_live_quotes(), {}),
    )
    live = live or {}
    live_vix = live.get("VIX") or {}
    if not vix_bars and not (live_vix.get("value") and live_vix.get("date")):
        return {
            "as_of": datetime.now(ET).isoformat(timespec="seconds"),
            "source": "cboe",
            "available": False,
            "note": "CBOE VIX 历史与延迟报价暂不可用。",
        }

    maps = {
        "VIX": _closes(vix_bars),
        "VIX9D": _closes(vix9d_bars),
        "VIX3M": _closes(vix3m_bars),
        "VIX6M": _closes(vix6m_bars),
        "VIX1Y": _closes(vix1y_bars),
    }
    live_maps = _live_maps(maps, live)
    vix_values = live_maps["VIX"]
    dates = sorted(vix_values)
    if not dates:
        return {
            "as_of": datetime.now(ET).isoformat(timespec="seconds"),
            "source": "cboe",
            "available": False,
            "note": "VIX 日收盘与延迟报价暂不可用。",
        }
    official_dates = sorted(maps["VIX"])
    official_last = official_dates[-1] if official_dates else None
    quote_merged = bool(
        live_vix.get("value")
        and live_vix.get("date")
        and (official_last is None or live_vix["date"] >= official_last)
    )
    as_of = dates[-1]
    spot_vix = vix_values[as_of]
    values_1y = [vix_values[day] for day in dates[-252:]]
    values_5y = [vix_values[day] for day in dates[-1260:]]

    change_1d = None
    previous_close = live_vix.get("previous_close") if quote_merged else None
    if previous_close is None and len(dates) >= 2:
        previous_close = vix_values[dates[-2]]
    if previous_close:
        change_1d = round((spot_vix / float(previous_close) - 1) * 100, 2)
    previous_month = _prior_value(vix_values, as_of, 30)
    change_1m = (
        round((spot_vix / previous_month - 1) * 100, 2)
        if previous_month
        else None
    )

    curve = _curve(as_of, live_maps)
    week_day = (
        official_dates[-6]
        if len(official_dates) >= 6
        else (official_dates[0] if official_dates else as_of)
    )
    prior_day = (
        official_dates[-22]
        if len(official_dates) >= 22
        else (official_dates[0] if official_dates else as_of)
    )
    quarter_day = (
        official_dates[-64]
        if len(official_dates) >= 64
        else (official_dates[0] if official_dates else as_of)
    )
    week_curve = _curve(week_day, live_maps)
    prior_curve = _curve(prior_day, live_maps)
    quarter_curve = _curve(quarter_day, live_maps)
    average_curve = _average_curve(official_dates, maps)

    vix3m = _closes(vix3m_bars)
    term_dates = sorted(set(maps["VIX"]) & set(vix3m))[-1300:]
    term_series = []
    for day in term_dates:
        near = maps["VIX"][day]
        far = vix3m[day]
        term_series.append(
            {
                "d": day,
                "vix": round(near, 2),
                "vix3m": round(far, 2),
                "spread": round(far - near, 2),
                "ratio": round(far / near, 3) if near else None,
            }
        )
    spread_values = [item["spread"] for item in term_series[-252:]]
    vix9d_live = _curve_value(curve, 9)
    vix3m_live = _curve_value(curve, 93)
    vix6m_live = _curve_value(curve, 184)
    spread = (
        round(vix3m_live - spot_vix, 2) if vix3m_live is not None else None
    )
    ratio = (
        round(vix3m_live / spot_vix, 3)
        if vix3m_live is not None and spot_vix
        else None
    )
    vix9d_ratio = round(vix9d_live / spot_vix, 3) if vix9d_live is not None and spot_vix else None
    vix6m_vix3m_ratio = (
        round(vix6m_live / vix3m_live, 3)
        if vix6m_live is not None and vix3m_live
        else None
    )
    front_slope_pct = round((ratio - 1) * 100, 2) if ratio is not None else None
    last_term_day = term_series[-1]["d"] if term_series else None
    if spread is not None and (last_term_day is None or as_of > last_term_day):
        spread_values = [*spread_values, spread]
    term_state = _term_state(ratio)

    vvix_map = _closes(vvix_bars)
    vvix_values = _live_maps({"VVIX": vvix_map}, live)["VVIX"]
    vvix_dates = sorted(vvix_values)
    vvix_value = vvix_values[vvix_dates[-1]] if vvix_dates else None
    vvix_1y = [vvix_values[day] for day in vvix_dates[-252:]]
    vvix_change_1m = None
    if vvix_value is not None and vvix_dates:
        prior_vvix = _prior_value(vvix_values, vvix_dates[-1], 30)
        if prior_vvix:
            vvix_change_1m = round((vvix_value / prior_vvix - 1) * 100, 2)
    vvix_vix_ratio = round(vvix_value / spot_vix, 2) if vvix_value is not None and spot_vix else None

    spy_bars = spy.get("bars") or []
    rv10_map = _realized_volatility(spy_bars, 10)
    rv_map = _realized_volatility(spy_bars, 21)
    rv63_map = _realized_volatility(spy_bars, 63)
    aligned = sorted(set(maps["VIX"]) & set(rv_map))[-1300:]
    realized_series = [
        {
            "d": day,
            "vix": round(maps["VIX"][day], 2),
            "rv": rv_map[day],
            "vrp": round(maps["VIX"][day] - rv_map[day], 2),
        }
        for day in aligned
    ]
    latest_rv10 = rv10_map.get(aligned[-1]) if aligned else None
    latest_rv = rv_map.get(aligned[-1]) if aligned else None
    latest_rv63 = rv63_map.get(aligned[-1]) if aligned else None
    vrp = round(spot_vix - latest_rv, 2) if latest_rv is not None else None
    vrp_ratio = round(spot_vix / latest_rv, 2) if latest_rv is not None and latest_rv > 0 else None
    vrp_values = [
        maps["VIX"][day] - rv_map[day]
        for day in aligned[-252:]
        if day in rv_map
    ]
    vrp_percentile = _percentile(vrp_values, vrp)

    stats = {
        "high_1y": round(max(values_1y), 2) if values_1y else None,
        "low_1y": round(min(values_1y), 2) if values_1y else None,
        "avg_1y": _mean(values_1y),
        "days_above_20": sum(1 for value in values_1y if value > 20),
        "percentile_1y": _percentile(values_1y, spot_vix),
        "percentile_5y": _percentile(values_5y, spot_vix),
        "vix9d_ratio": vix9d_ratio,
        "vix6m_vix3m_ratio": vix6m_vix3m_ratio,
        "vvix_vix_ratio": vvix_vix_ratio,
    }

    regime = _regime(spot_vix, ratio, term_state)
    return {
        "as_of": as_of,
        "source": "cboe+yahoo" if quote_merged else "cboe",
        "available": True,
        "spot": {
            "value": round(spot_vix, 2),
            "as_of": as_of,
            "as_of_label": (live_vix.get("as_of_label") or as_of)
            if quote_merged
            else (f"{official_last} 收盘" if official_last else None),
            "live": quote_merged,
            "delayed": bool(quote_merged and live_vix.get("delayed")),
            "previous_close": round(float(previous_close), 2) if previous_close else None,
            "change_1d": change_1d,
            "change_1m": change_1m,
            "percentile_1y": stats["percentile_1y"],
            "percentile_5y": stats["percentile_5y"],
        },
        "term": {
            "state": term_state,
            "spread": spread,
            "ratio": ratio,
            "front_slope_pct": front_slope_pct,
            "vix9d_ratio": vix9d_ratio,
            "vix6m_vix3m_ratio": vix6m_vix3m_ratio,
            "short_inverted": bool(vix9d_live is not None and vix9d_live > spot_vix),
            "spread_percentile": _percentile(spread_values, spread),
            "current": curve,
            "one_week": week_curve,
            "one_month": prior_curve,
            "three_month": quarter_curve,
            "one_year_average": average_curve,
        },
        "vvix": {
            "value": round(vvix_value, 2) if vvix_value is not None else None,
            "change_1m": vvix_change_1m,
            "ratio_to_vix": vvix_vix_ratio,
            "percentile_1y": _percentile(vvix_1y, vvix_value),
            "state": "偏高"
            if vvix_value is not None and vvix_value >= 110
            else "偏低"
            if vvix_value is not None and vvix_value < 80
            else "正常"
            if vvix_value is not None
            else None,
        },
        "realized": {
            "rv10": latest_rv10,
            "rv21": latest_rv,
            "rv63": latest_rv63,
            "vrp": vrp,
            "vrp_ratio": vrp_ratio,
            "vrp_percentile": vrp_percentile,
            "series": realized_series,
            "note": "VRP 为最新 VIX 减 SPY 历史 21 日已实现波动率（RV21）的代理差值，并非严格的事前方差风险溢价。",
        },
        "stats": stats,
        "regime": regime,
        "episodes": _episodes(vix_bars),
        "series": {
            "vix": _points(vix_values, 1300),
            "vvix": _points(vvix_values, 1300),
            "term": term_series,
        },
        "note": "历史为 CBOE 官方日度指数收盘价；最新点优先使用 Yahoo 延迟指数报价（通常延迟约 15 分钟），并保留官方历史。期限结构使用 VIX9D、VIX、VIX3M、VIX6M、VIX1Y，各期限保留自己的观测日期。VIX 为 30 天恒定到期隐含波动率，不是可交易价格；VRP 仅为 VIX−SPY 历史 RV21 代理差值。",
    }


@router.get("/overview")
async def overview() -> dict[str, Any]:
    return await cache.get_swr(
        "volatility:overview:v6",
        live_ttl(60, 600),
        _build,
        persist=True,
        max_stale=12 * 3600,
    )
