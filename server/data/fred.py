from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta
from typing import Any

from server.config import (
    CACHE_DIR,
    CREDIT_SERIES,
    FRED_HEADERS,
    FRED_SOURCE_METADATA,
    MACRO_OVERVIEW_SERIES,
    MACRO_SERIES,
)
from server.data import macro_theory
from server.data.cache import JsonCache
from server.data.http import UpstreamError, client_for

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
http = client_for("fred")
BASE = "https://fred.stlouisfed.org/graph/fredgraph.csv"

# 同比期数：日频约一年交易日、周频 52 周、月频 12 个月、季频 4 个季度。
YOY_PERIODS = {"d": 252, "w": 52, "m": 12, "q": 4}
CURVE_WINDOW_YEARS = 12
OVERVIEW_CACHE_KEY = "macro:overview:v15"
OVERVIEW_CACHE_TTL = 300
OVERVIEW_SERIES_WINDOWS = {
    CREDIT_SERIES["ig"]: 3,
    CREDIT_SERIES["hy"]: 3,
}
CURVE_TERMS = (
    ("3M", "DGS3MO"),
    ("1Y", "DGS1"),
    ("2Y", "DGS2"),
    ("5Y", "DGS5"),
    ("7Y", "DGS7"),
    ("10Y", "DGS10"),
    ("20Y", "DGS20"),
    ("30Y", "DGS30"),
)

# FRED 不可达时先快速熔断，避免每次页面请求都等满超时。按 60 秒滑窗计数。
_SEM = asyncio.Semaphore(6)
_BREAKER_LIMIT = 5
_BREAKER_WINDOW = 60.0
_BREAKER_COOLDOWN = 150.0
_breakers: dict[str, Any] = {"stamps": [], "down_until": 0.0}


def overview_window(series_id: str) -> int:
    return OVERVIEW_SERIES_WINDOWS.get(series_id, CURVE_WINDOW_YEARS)


def _note_failure() -> None:
    now = time.time()
    recent = [stamp for stamp in _breakers["stamps"] if now - stamp <= _BREAKER_WINDOW]
    recent.append(now)
    _breakers["stamps"] = recent
    if len(recent) >= _BREAKER_LIMIT:
        _breakers["down_until"] = now + _BREAKER_COOLDOWN
        _breakers["stamps"] = []
        logger.info("FRED circuit open for %.0fs", _BREAKER_COOLDOWN)


def _note_success() -> None:
    _breakers["stamps"] = []
    _breakers["down_until"] = 0.0


def _parse_csv(text: str) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    lines = text.strip().splitlines()
    for line in lines[1:]:
        parts = line.split(",")
        if len(parts) < 2:
            continue
        date_value, raw = parts[0].strip(), parts[1].strip()
        if not date_value or raw in ("", "."):
            continue
        try:
            value = float(raw)
        except ValueError:
            continue
        points.append({"d": date_value, "v": round(value, 4)})
    return points


def series_key(series_id: str, years: int) -> str:
    return f"fred:v2:{series_id}:{years}"


async def series_external(
    series_id: str, years: int = 10, ttl: float = 6 * 3600
) -> list[dict[str, Any]]:
    """Fetch any FRED series ID without the macro allowlist (used by signal panels)."""
    key = series_key(series_id, years)

    async def factory() -> list[dict[str, Any]]:
        if time.time() < _breakers["down_until"]:
            raise UpstreamError("FRED circuit open")
        start = (datetime.now() - timedelta(days=int(years * 365.25) + 40)).strftime("%Y-%m-%d")
        try:
            async with _SEM:
                text = await http.get_text(
                    BASE,
                    params={"id": series_id, "cosd": start},
                    headers=FRED_HEADERS,
                    timeout=12,
                    retries=1,
                )
        except Exception:
            _note_failure()
            raise
        points = _parse_csv(text)
        if not points:
            _note_failure()
            raise UpstreamError(f"FRED returned no observations for {series_id}")
        _note_success()
        return points

    return await cache.get(key, ttl, factory)


async def series_raw(series_id: str, years: int = 10) -> list[dict[str, Any]]:
    if series_id not in MACRO_SERIES:
        raise ValueError(f"unsupported FRED series {series_id}")
    return await series_external(series_id, years, ttl=MACRO_SERIES[series_id]["ttl"])


def _month_index(day: str) -> int | None:
    try:
        year = int(day[:4])
        month = int(day[5:7])
        if 1 <= month <= 12:
            return year * 12 + (month - 1)
    except (TypeError, ValueError):
        pass
    return None


def _mom(points: list[dict[str, Any]]) -> float | None:
    """最新一期环比百分比；月频序列校验相邻月份连续。"""
    if len(points) < 2:
        return None
    prev_m = _month_index(points[-2]["d"])
    curr_m = _month_index(points[-1]["d"])
    if prev_m is not None and curr_m is not None and curr_m - prev_m not in (0, 1):
        return None
    previous = points[-2]["v"]
    latest = points[-1]["v"]
    if previous <= 0:
        return None
    return round((latest / previous - 1) * 100, 2)


def _yoy(points: list[dict[str, Any]], periods: int = 12) -> list[dict[str, Any]]:
    """按精确月份（月频）或观测期数计算同比百分比，不跨越缺失期。"""
    if len(points) <= periods:
        return []
    if periods == 12:
        by_month = {
            m: point["v"]
            for point in points
            if (m := _month_index(point["d"])) is not None
        }
        if len(by_month) == len(points):
            result = []
            for point in points:
                m = _month_index(point["d"])
                if m is None or (m - 12) not in by_month:
                    continue
                previous = by_month[m - 12]
                if previous == 0:
                    continue
                result.append(
                    {"d": point["d"], "v": round((point["v"] / previous - 1) * 100, 2)}
                )
            return result
    result = []
    for index in range(periods, len(points)):
        previous = points[index - periods]["v"]
        if previous == 0:
            continue
        result.append(
            {
                "d": points[index]["d"],
                "v": round((points[index]["v"] / previous - 1) * 100, 2),
            }
        )
    return result


def _annualized_months(points: list[dict[str, Any]], months: int) -> list[dict[str, Any]]:
    """季调月频指数的 N 个月年化增速：(Xt / Xt-N)^(12/N) - 1，严格按自然月匹配。"""
    if months not in (3, 6) or len(points) <= months:
        return []
    power = 12 / months
    by_month = {
        m: point["v"]
        for point in points
        if (m := _month_index(point["d"])) is not None
    }
    if len(by_month) == len(points):
        result = []
        for point in points:
            m = _month_index(point["d"])
            if m is None or (m - months) not in by_month:
                continue
            base = by_month[m - months]
            latest = point["v"]
            if base <= 0 or latest < 0:
                continue
            result.append(
                {"d": point["d"], "v": round(((latest / base) ** power - 1) * 100, 2)}
            )
        return result
    result = []
    for index in range(months, len(points)):
        latest = points[index]["v"]
        base = points[index - months]["v"]
        if base <= 0 or latest < 0:
            continue
        result.append(
            {"d": points[index]["d"], "v": round(((latest / base) ** power - 1) * 100, 2)}
        )
    return result


def _annualized_3m(points: list[dict[str, Any]]) -> float | None:
    """季调月频指数的 3 个月年化增速：(Xt/Xt-3)^4-1。"""
    series = _annualized_3m_series(points)
    return series[-1]["v"] if series else None


def _annualized_3m_series(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return _annualized_months(points, 3)


def _annualized_6m(points: list[dict[str, Any]]) -> float | None:
    """季调月频指数的 6 个月年化增速：(Xt/Xt-6)^2-1。"""
    series = _annualized_6m_series(points)
    return series[-1]["v"] if series else None


def _annualized_6m_series(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return _annualized_months(points, 6)


def _percentile(points: list[dict[str, Any]], current: float | None = None, min_obs: int = 20) -> float | None:
    values = [point["v"] for point in points if point.get("v") is not None]
    if len(values) < min_obs:
        return None
    target = values[-1] if current is None else current
    if target is None:
        return None
    return round(sum(1 for value in values if value <= target) / len(values) * 100, 1)


def _sample(points: list[dict[str, Any]], max_points: int = 280) -> list[dict[str, Any]]:
    """分桶保留局部极值（Min-Max）并严格保留首尾，防止长日频序列抹平宏观冲击尖峰。"""
    if len(points) <= max_points:
        return points
    if max_points <= 1:
        return points[-1:]
    if max_points <= 3:
        return [points[0], points[-1]][:max_points]
    interior = points[1:-1]
    buckets = max(1, (max_points - 2) // 2)
    step = len(interior) / buckets
    selected: list[dict[str, Any]] = [points[0]]
    for bucket in range(buckets):
        start = int(bucket * step)
        end = int((bucket + 1) * step) if bucket < buckets - 1 else len(interior)
        chunk = interior[start:end]
        if not chunk:
            continue
        min_idx = min(range(len(chunk)), key=lambda i: chunk[i]["v"])
        max_idx = max(range(len(chunk)), key=lambda i: chunk[i]["v"])
        if min_idx == max_idx:
            selected.append(chunk[min_idx])
        elif min_idx < max_idx:
            selected.append(chunk[min_idx])
            selected.append(chunk[max_idx])
        else:
            selected.append(chunk[max_idx])
            selected.append(chunk[min_idx])
    selected.append(points[-1])
    return selected[:max_points]


def _window(
    points: list[dict[str, Any]], years: int, max_points: int = 320
) -> list[dict[str, Any]]:
    if not points:
        return []
    try:
        anchor = datetime.strptime(points[-1]["d"], "%Y-%m-%d")
    except ValueError:
        return _sample(points, max_points)
    cutoff = (anchor - timedelta(days=int(years * 365.25))).strftime("%Y-%m-%d")
    return _sample([point for point in points if point["d"] >= cutoff], max_points)


def _last(points: list[dict[str, Any]]) -> dict[str, Any] | None:
    return points[-1] if points else None


def _value(points: list[dict[str, Any]]) -> float | None:
    latest = _last(points)
    return latest["v"] if latest else None


def _date(points: list[dict[str, Any]]) -> str | None:
    latest = _last(points)
    return latest["d"] if latest else None


def _latest_date(*groups: list[dict[str, Any]]) -> str | None:
    dates = [group[-1]["d"] for group in groups if group]
    return max(dates) if dates else None


def _delta(points: list[dict[str, Any]], back: int) -> float | None:
    if back < 1 or len(points) <= back:
        return None
    return round(points[-1]["v"] - points[-1 - back]["v"], 4)


def _point_on_or_before(
    points: list[dict[str, Any]], target: str
) -> dict[str, Any] | None:
    for point in reversed(points):
        if point["d"] <= target:
            return point
    return None


def _format(value: float | None, digits: int = 2, suffix: str = "") -> str:
    return "—" if value is None else f"{value:.{digits}f}{suffix}"


def _rolling_mean(
    points: list[dict[str, Any]], window: int
) -> list[dict[str, Any]]:
    if window < 1 or len(points) < window:
        return []
    result = []
    for index in range(window - 1, len(points)):
        values = [point["v"] for point in points[index - window + 1 : index + 1]]
        result.append(
            {
                "d": points[index]["d"],
                "v": round(sum(values) / window, 4),
            }
        )
    return result


def _claims_4wk(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {**point, "v": round(point["v"], 1)}
        for point in _rolling_mean(points, 4)
    ]


def _payroll_changes(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """PAYEMS 月度环比增量，单位为千人。"""
    return [
        {
            "d": points[index]["d"],
            "v": round(points[index]["v"] - points[index - 1]["v"], 1),
        }
        for index in range(1, len(points))
    ]


def _cycle_phase(x: float | None, y: float | None) -> tuple[str, str]:
    """按增长动能（CFNAI 3M，0 为中性）与核心通胀（2% 参考）划分环境。"""
    if x is None or y is None:
        return "unknown", "数据不足"
    if x >= 0 and y < 2:
        return "recovery", "复苏"
    if x >= 0 and y >= 2:
        return "reflation", "再通胀"
    if y < 2:
        return "slowdown", "放缓"
    return "stagflation", "滞胀"


def _cycle_analysis(
    cfnai_3m: list[dict[str, Any]],
    inflation_yoy: list[dict[str, Any]],
    months: int = 36,
    *,
    inflation_label: str = "核心 CPI 同比",
) -> dict[str, Any]:
    """按月份对齐 CFNAI 3M 与通胀同比，输出最近 36 个月的环境轨迹与 3 个月动量方向。"""
    cfnai_map = {
        str(point["d"])[:7]: point["v"]
        for point in cfnai_3m
        if point.get("v") is not None
    }
    infl_map = {
        str(point["d"])[:7]: point["v"]
        for point in inflation_yoy
        if point.get("v") is not None
    }
    common = sorted(set(cfnai_map) & set(infl_map))[-max(1, int(months)):]
    trail = [
        {
            "date": f"{month}-01",
            "x": round(cfnai_map[month], 3),
            "y": round(infl_map[month], 3),
        }
        for month in common
    ]
    current = trail[-1] if trail else None
    phase, label = _cycle_phase(
        current["x"] if current else None,
        current["y"] if current else None,
    )
    momentum: dict[str, Any] = {
        "dx_3m": None,
        "dy_3m": None,
        "growth_dir": "unknown",
        "inflation_dir": "unknown",
        "label": "动量样本不足",
    }
    if len(trail) >= 4:
        prior = trail[-4]
        dx = round(current["x"] - prior["x"], 3)
        dy = round(current["y"] - prior["y"], 3)
        g_dir = "up" if dx > 0.03 else ("down" if dx < -0.03 else "flat")
        i_dir = "up" if dy > 0.05 else ("down" if dy < -0.05 else "flat")
        g_text = {"up": "增长回升", "down": "增长走弱", "flat": "增长走平"}[g_dir]
        i_text = {"up": "通胀抬头", "down": "通胀降温", "flat": "通胀走平"}[i_dir]
        momentum = {
            "dx_3m": dx,
            "dy_3m": dy,
            "growth_dir": g_dir,
            "inflation_dir": i_dir,
            "label": f"{g_text} · {i_text}",
            "prior_date": prior["date"],
        }
    detail = (
        f"增长动能 CFNAI 3M {current['x']:+.2f}（0 为趋势中性），"
        f"{inflation_label} {current['y']:.2f}%（2% 为参考）；"
        f"当前环境归类为{label}（3M 动量：{momentum['label']}）。轨迹用于组织信息，不是周期预测。"
        if current
        else f"CFNAI 3M 与{inflation_label}缺少共同月份，暂无法定位周期。"
    )
    return {
        "phase": phase,
        "label": label,
        "inflation_label": inflation_label,
        "current": current,
        "momentum": momentum,
        "trail": trail,
        "months": months,
        "thresholds": {"growth": 0, "inflation": 2},
        "as_of": current["date"] if current else None,
        "detail": detail,
        "note": "按共同参考月份对齐；只使用已发布数据，不使用未来观测或外推。",
    }


def _align_pairs(
    left: list[dict[str, Any]], right: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    right_map = {point["d"]: point["v"] for point in right}
    pairs = [
        {"d": point["d"], "left": point["v"], "right": right_map[point["d"]]}
        for point in left
        if point["d"] in right_map
    ]
    pairs.sort(key=lambda item: item["d"])
    return pairs


def _spread_points(
    long_points: list[dict[str, Any]], short_points: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """长期减短期，只保留两边在同一参考日都有观测的点。"""
    short_map = {point["d"]: point["v"] for point in short_points}
    points = [
        {"d": point["d"], "v": round(point["v"] - short_map[point["d"]], 3)}
        for point in long_points
        if point["d"] in short_map
    ]
    points.sort(key=lambda item: item["d"])
    return points


def _butterfly_2s5s10s(
    dgs2: list[dict[str, Any]],
    dgs5: list[dict[str, Any]],
    dgs10: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """2s5s10s 蝶式利差 = (2 * 5Y - 2Y - 10Y) * 100（bp），衡量曲线腹部定价与政策拐点预期。"""
    m2 = {p["d"]: p["v"] for p in dgs2}
    m5 = {p["d"]: p["v"] for p in dgs5}
    m10 = {p["d"]: p["v"] for p in dgs10}
    common = sorted(set(m2) & set(m5) & set(m10))
    return [
        {"d": d, "v": round((2 * m5[d] - m2[d] - m10[d]) * 100, 1)}
        for d in common
    ]


def _curve_spread_stats(name: str, points: list[dict[str, Any]]) -> dict[str, Any]:
    latest = _last(points)
    if not latest:
        return {
            "name": name,
            "current": None,
            "change_1m": None,
            "change_1y": None,
            "percentile": None,
            "inverted": None,
            "consecutive_inverted": 0,
            "as_of": None,
        }
    anchor = datetime.strptime(latest["d"], "%Y-%m-%d")
    prior_1m = _point_on_or_before(points, (anchor - timedelta(days=30)).strftime("%Y-%m-%d"))
    prior_1y = _point_on_or_before(points, (anchor - timedelta(days=365)).strftime("%Y-%m-%d"))
    consecutive_inverted = 0
    for point in reversed(points):
        if point["v"] < 0:
            consecutive_inverted += 1
        else:
            break
    return {
        "name": name,
        "current": round(latest["v"], 3),
        "change_1m": round(latest["v"] - prior_1m["v"], 3) if prior_1m else None,
        "change_1y": round(latest["v"] - prior_1y["v"], 3) if prior_1y else None,
        "percentile": _percentile(points, latest["v"]),
        "inverted": latest["v"] < 0,
        "consecutive_inverted": consecutive_inverted,
        "as_of": latest["d"],
    }


def _curve_regime(
    dgs10: list[dict[str, Any]],
    dgs2: list[dict[str, Any]],
    lookback: int = 21,
) -> dict[str, Any]:
    pairs = _align_pairs(dgs10, dgs2)
    if len(pairs) <= lookback:
        return {
            "id": "unknown",
            "label": "数据不足",
            "detail": f"10Y 与 2Y 的共同交易日不足 {lookback + 1} 个，暂无法判定曲线形态。",
            "window": lookback,
            "as_of": None,
            "change_10y": None,
            "change_2y": None,
            "change_spread": None,
        }
    start = pairs[-1 - lookback]
    end = pairs[-1]
    change_10y = round(end["left"] - start["left"], 3)
    change_2y = round(end["right"] - start["right"], 3)
    change_spread = round(change_10y - change_2y, 3)
    if change_10y < 0:
        bull = True
    elif change_10y > 0:
        bull = False
    else:
        bull = change_2y <= 0
    steep = change_spread > 0
    if bull and steep:
        regime_id, label = "bull_steepener", "牛陡"
    elif bull and not steep:
        regime_id, label = "bull_flattener", "牛平"
    elif steep:
        regime_id, label = "bear_steepener", "熊陡"
    else:
        regime_id, label = "bear_flattener", "熊平"
    detail = (
        f"过去 {lookback} 个共同交易日：10Y {change_10y:+.2f} 个百分点，"
        f"2Y {change_2y:+.2f} 个百分点，10Y-2Y 利差 {change_spread:+.2f} 个百分点，"
        f"归类为{label}。区间 {start['d']} 至 {end['d']}。"
    )
    return {
        "id": regime_id,
        "label": label,
        "detail": detail,
        "window": lookback,
        "as_of": end["d"],
        "change_10y": change_10y,
        "change_2y": change_2y,
        "change_spread": change_spread,
    }


def _real_policy_series(
    fedfunds: list[dict[str, Any]], core_pce_yoy: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """月频 FEDFUNDS 减同一参考月的核心 PCE 同比；不使用目标利率或 CPI。"""
    pce_by_month = {point["d"][:7]: point["v"] for point in core_pce_yoy}
    result = []
    for point in fedfunds:
        month = point["d"][:7]
        if month not in pce_by_month:
            continue
        result.append({"d": point["d"], "v": round(point["v"] - pce_by_month[month], 2)})
    result.sort(key=lambda item: item["d"])
    return result


def _card(
    series_id: str,
    points: list[dict[str, Any]],
    *,
    label: str | None = None,
    back: int = 1,
    delta_label: str = "较上期",
    decimals: int = 2,
    unit: str | None = None,
) -> dict[str, Any] | None:
    latest = _last(points)
    if not latest:
        return None
    meta = MACRO_SERIES.get(series_id, {})
    return {
        "id": series_id,
        "label": label or meta.get("label", series_id),
        "value": latest["v"],
        "unit": unit if unit is not None else meta.get("unit", ""),
        "decimals": decimals,
        "delta": _delta(points, back),
        "delta_label": delta_label,
        "as_of": latest["d"],
    }


def _tone(status: str) -> str:
    return {
        "triggered": "danger",
        "watch": "warning",
        "clear": "ok",
        "unknown": "neutral",
    }[status]


def _watch_item(
    watch_id: str,
    label: str,
    status: str,
    value: float | None,
    detail: str,
    as_of: str | None,
    threshold_note: str,
    *,
    percentile: float | None = None,
    delta_3m: float | None = None,
    threshold_gap: float | None = None,
    unit: str = "",
) -> dict[str, Any]:
    return {
        "id": watch_id,
        "label": label,
        "status": status,
        "tone": _tone(status),
        "value": value,
        "unit": unit,
        "percentile": percentile,
        "delta_3m": delta_3m,
        "threshold_gap": threshold_gap,
        "detail": detail,
        "as_of": as_of,
        "threshold_note": threshold_note,
        "evidence_only": True,
    }


def _wednesday_map(points: list[dict[str, Any]]) -> dict[str, float]:
    result: dict[str, float] = {}
    for point in points:
        try:
            is_wednesday = datetime.strptime(point["d"], "%Y-%m-%d").weekday() == 2
        except (TypeError, ValueError):
            continue
        if is_wednesday:
            result[point["d"]] = point["v"]
    return result


def _liquidity_series(
    walcl: list[dict[str, Any]],
    wdtgal: list[dict[str, Any]],
    rrpontsyd: list[dict[str, Any]],
    wrbwfrbl: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """返回十亿美元净流动性代理及独立准备金核对序列。

    WALCL/WDTGAL 从百万美元除以 1000，RRP 原始单位已是十亿美元。
    RRP 必须与周频序列在同一周三精确匹配，不前向填充；准备金独立换算。
    """
    assets = _wednesday_map(walcl)
    tga = _wednesday_map(wdtgal)
    rrp = _wednesday_map(rrpontsyd)
    common_dates = sorted(set(assets) & set(tga) & set(rrp))
    net = [
        {
            "d": date_value,
            "v": round(assets[date_value] / 1000 - tga[date_value] / 1000 - rrp[date_value], 3),
        }
        for date_value in common_dates
    ]
    reserve_map = _wednesday_map(wrbwfrbl)
    reserves = [
        {"d": date_value, "v": round(reserve_map[date_value] / 1000, 3)}
        for date_value in sorted(reserve_map)
    ]
    return net, reserves


def _series_sample(points: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "start": points[0]["d"] if points else None,
        "end": points[-1]["d"] if points else None,
        "observations": len(points),
    }


def _curve_snapshot(
    raw: dict[str, list[dict[str, Any]]], before: str | None = None
) -> tuple[list[dict[str, Any]], str | None]:
    """以各可用期限的共同交易日构造截面，缺失期限保留为空，不跨点补值。"""
    available = {
        series_id: points
        for _, series_id in CURVE_TERMS
        if (points := raw.get(series_id, []))
    }
    common_dates: set[str] | None = None
    for points in available.values():
        dates = {point["d"] for point in points}
        common_dates = dates if common_dates is None else common_dates & dates
    eligible = [
        date_value
        for date_value in (common_dates or set())
        if before is None or date_value <= before
    ]
    anchor = max(eligible) if eligible else None
    snapshot = []
    for term, series_id in CURVE_TERMS:
        point_map = {point["d"]: point["v"] for point in raw.get(series_id, [])}
        value = point_map.get(anchor) if anchor else None
        snapshot.append(
            {
                "term": term,
                "value": value,
                "as_of": anchor if value is not None else None,
            }
        )
    return snapshot, anchor


def _target_mid_series(
    upper: list[dict[str, Any]], lower: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    return [
        {"d": pair["d"], "v": round((pair["left"] + pair["right"]) / 2, 3)}
        for pair in _align_pairs(upper, lower)
    ]


def _scale_points(
    points: list[dict[str, Any]], factor: float, digits: int = 2
) -> list[dict[str, Any]]:
    return [
        {"d": point["d"], "v": round(point["v"] * factor, digits)}
        for point in points
        if point.get("v") is not None
    ]


def _align_month_diff(
    left: list[dict[str, Any]], right: list[dict[str, Any]], digits: int = 2
) -> list[dict[str, Any]]:
    """仅按精确共同月份计算 left - right，避免参考月错位。"""
    right_map = {str(p["d"])[:7]: p["v"] for p in right if p.get("v") is not None}
    out = []
    for point in left:
        if point.get("v") is None:
            continue
        month = str(point["d"])[:7]
        if month in right_map:
            out.append({"d": f"{month}-01", "v": round(point["v"] - right_map[month], digits)})
    out.sort(key=lambda item: item["d"])
    return out


def _corridor_position_series(
    effr: list[dict[str, Any]],
    lower: list[dict[str, Any]],
    upper: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """EFFR 在目标区间内的相对位置（0%=下限，100%=上限），衡量准备金稀缺度。"""
    lmap = {p["d"]: p["v"] for p in lower}
    umap = {p["d"]: p["v"] for p in upper}
    out = []
    for point in effr:
        d = point["d"]
        if d in lmap and d in umap and umap[d] > lmap[d]:
            pos = (point["v"] - lmap[d]) / (umap[d] - lmap[d]) * 100
            out.append({"d": d, "v": round(pos, 1)})
    out.sort(key=lambda item: item["d"])
    return out


def _credit_spread_stats(
    name: str, bp_points: list[dict[str, Any]]
) -> dict[str, Any]:
    latest = _last(bp_points)
    if not latest:
        return {
            "name": name,
            "current_bp": None,
            "change_1m_bp": None,
            "change_3m_bp": None,
            "percentile": None,
            "as_of": None,
        }
    anchor = datetime.strptime(latest["d"], "%Y-%m-%d")
    p1m = _point_on_or_before(bp_points, (anchor - timedelta(days=30)).strftime("%Y-%m-%d"))
    p3m = _point_on_or_before(bp_points, (anchor - timedelta(days=90)).strftime("%Y-%m-%d"))
    return {
        "name": name,
        "current_bp": round(latest["v"], 1),
        "change_1m_bp": round(latest["v"] - p1m["v"], 1) if p1m else None,
        "change_3m_bp": round(latest["v"] - p3m["v"], 1) if p3m else None,
        "percentile": _percentile(bp_points, latest["v"]),
        "as_of": latest["d"],
    }


def _liquidity_decomposition(
    walcl: list[dict[str, Any]],
    wdtgal: list[dict[str, Any]],
    rrpontsyd: list[dict[str, Any]],
    wrbwfrbl: list[dict[str, Any]],
    net_points: list[dict[str, Any]],
) -> dict[str, Any]:
    """共同周三口径下的资产负债表分项与 4W/13W 精确贡献拆解（单位：十亿美元）。"""
    assets = _wednesday_map(walcl)
    tga = _wednesday_map(wdtgal)
    rrp = _wednesday_map(rrpontsyd)
    reserves = _wednesday_map(wrbwfrbl)
    common = [p["d"] for p in net_points if p["d"] in assets and p["d"] in tga and p["d"] in rrp]

    walcl_series = [{"d": d, "v": round(assets[d] / 1000, 3)} for d in common]
    tga_series = [{"d": d, "v": round(tga[d] / 1000, 3)} for d in common]
    rrp_series = [{"d": d, "v": round(rrp[d], 3)} for d in common]

    components: dict[str, Any] = {
        "walcl": walcl_series[-1]["v"] if walcl_series else None,
        "tga": tga_series[-1]["v"] if tga_series else None,
        "rrp": rrp_series[-1]["v"] if rrp_series else None,
        "as_of": common[-1] if common else None,
        "reserves_to_assets_pct": None,
    }
    res_common = sorted(set(assets) & set(reserves))
    if res_common:
        last_d = res_common[-1]
        if assets[last_d] > 0:
            components["reserves_to_assets_pct"] = round(reserves[last_d] / assets[last_d] * 100, 2)

    def _bridge(back: int) -> list[dict[str, Any]]:
        if len(common) <= back:
            return []
        start_d, end_d = common[-1 - back], common[-1]
        return [
            {
                "id": "WALCL",
                "label": "美联储总资产",
                "value": round(assets[end_d] / 1000, 3),
                "contribution": round((assets[end_d] - assets[start_d]) / 1000, 3),
            },
            {
                "id": "WDTGAL",
                "label": "财政部 TGA（反号）",
                "value": round(tga[end_d] / 1000, 3),
                "contribution": round(-(tga[end_d] - tga[start_d]) / 1000, 3),
            },
            {
                "id": "RRPONTSYD",
                "label": "隔夜逆回购 RRP（反号）",
                "value": round(rrp[end_d], 3),
                "contribution": round(-(rrp[end_d] - rrp[start_d]), 3),
            },
        ]

    return {
        "components": components,
        "bridge_4w": _bridge(4),
        "bridge_13w": _bridge(13),
        "series": {"walcl": walcl_series, "tga": tga_series, "rrp": rrp_series},
    }


def _overview_payload(raw: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    cpi_raw = raw.get("CPIAUCSL", [])
    core_cpi_raw = raw.get("CPILFESL", [])
    pce_raw = raw.get("PCEPI", [])
    core_pce_raw = raw.get("PCEPILFE", [])
    cpi_yoy = _yoy(cpi_raw, 12)
    core_cpi_yoy = _yoy(core_cpi_raw, 12)
    pce_yoy = _yoy(pce_raw, 12)
    core_pce_yoy = _yoy(core_pce_raw, 12)
    cpi_3m = _annualized_3m_series(cpi_raw)
    core_cpi_3m = _annualized_3m_series(core_cpi_raw)
    pce_3m = _annualized_3m_series(pce_raw)
    core_pce_3m = _annualized_3m_series(core_pce_raw)
    cpi_6m = _annualized_6m_series(cpi_raw)
    core_cpi_6m = _annualized_6m_series(core_cpi_raw)
    pce_6m = _annualized_6m_series(pce_raw)
    core_pce_6m = _annualized_6m_series(core_pce_raw)
    core_wedge_series = _align_month_diff(core_cpi_yoy, core_pce_yoy)

    # 周期定位优先采用美联储 2% 政策目标锚（核心 PCE 同比），保留核心 CPI 同比作并列对照；返回近 60 个月供前端切换区间。
    cycle_pce = _cycle_analysis(
        raw.get("CFNAIMA3", []), core_pce_yoy, months=60, inflation_label="核心 PCE 同比"
    )
    cycle_cpi = _cycle_analysis(
        raw.get("CFNAIMA3", []), core_cpi_yoy, months=60, inflation_label="核心 CPI 同比"
    )
    primary_anchor = "core_pce" if cycle_pce["trail"] else ("core_cpi" if cycle_cpi["trail"] else "core_pce")
    primary_cycle = cycle_pce if primary_anchor == "core_pce" else cycle_cpi
    cycle = {
        **primary_cycle,
        "anchor": primary_anchor,
        "anchors": {
            "core_pce": cycle_pce,
            "core_cpi": cycle_cpi,
        },
    }

    sahm_points = raw.get("SAHMREALTIME", [])
    claims_4wk = _claims_4wk(raw.get("ICSA", []))
    continued_4wk = _claims_4wk(raw.get("CCSA", []))
    payroll_changes = _payroll_changes(raw.get("PAYEMS", []))
    payroll_3m = _rolling_mean(payroll_changes, 3)
    payroll_6m = _rolling_mean(payroll_changes, 6)
    wage_raw = raw.get("CES0500000003", [])
    wage_yoy = _yoy(wage_raw, 12)
    wage_3m = _annualized_3m_series(wage_raw)
    real_wage_yoy = _align_month_diff(wage_yoy, cpi_yoy)
    prime_epop = raw.get("LNS12300060", [])
    indpro_raw = raw.get("INDPRO", [])
    indpro_yoy = _yoy(indpro_raw, 12)
    indpro_3m = _annualized_3m_series(indpro_raw)
    permit_raw = raw.get("PERMIT", [])
    permit_3m = _rolling_mean(permit_raw, 3)
    permit_yoy = _yoy(permit_raw, 12)
    real_policy_points = _real_policy_series(raw.get("FEDFUNDS", []), core_pce_yoy)

    spread_10y2y = _spread_points(raw.get("DGS10", []), raw.get("DGS2", []))
    spread_10y3m = _spread_points(raw.get("DGS10", []), raw.get("DGS3MO", []))
    spread_30y5y = _spread_points(raw.get("DGS30", []), raw.get("DGS5", []))
    butterfly_2s5s10s = _butterfly_2s5s10s(
        raw.get("DGS2", []), raw.get("DGS5", []), raw.get("DGS10", [])
    )
    multi_curve = macro_theory.multi_horizon_curves(raw, _curve_snapshot)
    curve_now = multi_curve["current"]
    curve_anchor = multi_curve["as_of"]
    curve_last_month = multi_curve["snapshots"]["1m"]["points"]
    curve_last_month_anchor = multi_curve["snapshots"]["1m"]["as_of"]
    curve_last_year = multi_curve["snapshots"]["1y"]["points"]
    curve_last_year_anchor = multi_curve["snapshots"]["1y"]["as_of"]
    curve_regime = _curve_regime(raw.get("DGS10", []), raw.get("DGS2", []), 21)
    curve_regime_3m = _curve_regime(raw.get("DGS10", []), raw.get("DGS2", []), 63)

    target_upper_points = raw.get("DFEDTARU", [])
    target_lower_points = raw.get("DFEDTARL", [])
    target_mid_points = _target_mid_series(target_upper_points, target_lower_points)
    target_anchor = _date(target_mid_points)
    target_upper = _value(target_upper_points)
    target_lower = _value(target_lower_points)
    target_mid = _value(target_mid_points)

    def target_mid_at(days_back: int) -> float | None:
        if not target_anchor:
            return None
        target_date = (
            datetime.strptime(target_anchor, "%Y-%m-%d") - timedelta(days=days_back)
        ).strftime("%Y-%m-%d")
        prior = _point_on_or_before(target_mid_points, target_date)
        return prior["v"] if prior else None

    target_mid_6m = target_mid_at(182)
    target_mid_12m = target_mid_at(365)
    sofr_iorb_bp = _scale_points(_spread_points(raw.get("SOFR", []), raw.get("IORB", [])), 100, 1)
    effr_iorb_bp = _scale_points(_spread_points(raw.get("EFFR", []), raw.get("IORB", [])), 100, 1)
    sofr_effr_bp = _scale_points(_spread_points(raw.get("SOFR", []), raw.get("EFFR", [])), 100, 1)
    corridor_pos = _corridor_position_series(
        raw.get("EFFR", []), target_lower_points, target_upper_points
    )
    sofr_recent = sofr_iorb_bp[-20:]
    policy_corridor_series = {
        "target_upper": _window(target_upper_points, 12, 360),
        "target_lower": _window(target_lower_points, 12, 360),
        "effective": _window(raw.get("EFFR", []), 12, 360),
        "sofr": _window(raw.get("SOFR", []), 12, 360),
        "iorb": _window(raw.get("IORB", []), 12, 360),
        "sofr_iorb_bp": _window(sofr_iorb_bp, 12, 360),
    }
    policy = {
        "target_lower": target_lower,
        "target_upper": target_upper,
        "target_mid": target_mid,
        "effective": _value(raw.get("EFFR", [])),
        "sofr": _value(raw.get("SOFR", [])),
        "iorb": _value(raw.get("IORB", [])),
        "target_change_6m": (
            round(target_mid - target_mid_6m, 3)
            if target_mid is not None and target_mid_6m is not None
            else None
        ),
        "target_change_12m": (
            round(target_mid - target_mid_12m, 3)
            if target_mid is not None and target_mid_12m is not None
            else None
        ),
        "plumbing": {
            "sofr_iorb_bp": _value(sofr_iorb_bp),
            "sofr_iorb_as_of": _date(sofr_iorb_bp),
            "sofr_above_iorb_20d": sum(1 for p in sofr_recent if p["v"] > 0),
            "sofr_sample_20d": len(sofr_recent),
            "sofr_iorb_percentile": _percentile(sofr_iorb_bp),
            "effr_iorb_bp": _value(effr_iorb_bp),
            "sofr_effr_bp": _value(sofr_effr_bp),
            "corridor_position_pct": _value(corridor_pos),
            "corridor_position_as_of": _date(corridor_pos),
        },
        "as_of": _latest_date(
            target_upper_points,
            target_lower_points,
            raw.get("EFFR", []),
            raw.get("SOFR", []),
            raw.get("IORB", []),
        ),
        "series_as_of": {
            "target": target_anchor,
            "effective": _date(raw.get("EFFR", [])),
            "sofr": _date(raw.get("SOFR", [])),
            "iorb": _date(raw.get("IORB", [])),
        },
        "note": "目标区间来自 DFEDTARU/DFEDTARL；EFFR、SOFR、IORB 为官方发布值。资金管道利差（SOFR−IORB、EFFR−IORB、走廊分位）均按共同交易日计算。",
    }

    core_pce_latest = _value(core_pce_yoy)
    inflation = {
        "cpi_yoy": _value(cpi_yoy),
        "core_cpi_yoy": _value(core_cpi_yoy),
        "pce_yoy": _value(pce_yoy),
        "core_pce_yoy": core_pce_latest,
        "cpi_3m_annualized": _value(cpi_3m),
        "core_cpi_3m_annualized": _value(core_cpi_3m),
        "pce_3m_annualized": _value(pce_3m),
        "core_pce_3m_annualized": _value(core_pce_3m),
        "cpi_6m_annualized": _value(cpi_6m),
        "core_cpi_6m_annualized": _value(core_cpi_6m),
        "pce_6m_annualized": _value(pce_6m),
        "core_pce_6m_annualized": _value(core_pce_6m),
        "cpi_mom": _mom(cpi_raw),
        "core_cpi_mom": _mom(core_cpi_raw),
        "pce_mom": _mom(pce_raw),
        "core_pce_mom": _mom(core_pce_raw),
        "core_cpi_pce_wedge": _value(core_wedge_series),
        "core_pce_vs_target": round(core_pce_latest - 2.0, 2) if core_pce_latest is not None else None,
        "pulse": [
            {
                "id": "core_pce",
                "label": "核心 PCE（美联储锚）",
                "mom": _mom(core_pce_raw),
                "ann_3m": _value(core_pce_3m),
                "ann_6m": _value(core_pce_6m),
                "yoy": core_pce_latest,
                "as_of": _date(core_pce_raw),
            },
            {
                "id": "pce",
                "label": "整体 PCE",
                "mom": _mom(pce_raw),
                "ann_3m": _value(pce_3m),
                "ann_6m": _value(pce_6m),
                "yoy": _value(pce_yoy),
                "as_of": _date(pce_raw),
            },
            {
                "id": "core_cpi",
                "label": "核心 CPI",
                "mom": _mom(core_cpi_raw),
                "ann_3m": _value(core_cpi_3m),
                "ann_6m": _value(core_cpi_6m),
                "yoy": _value(core_cpi_yoy),
                "as_of": _date(core_cpi_raw),
            },
            {
                "id": "cpi",
                "label": "整体 CPI",
                "mom": _mom(cpi_raw),
                "ann_3m": _value(cpi_3m),
                "ann_6m": _value(cpi_6m),
                "yoy": _value(cpi_yoy),
                "as_of": _date(cpi_raw),
            },
        ],
        "as_of": {
            "cpi_yoy": _date(cpi_yoy),
            "core_cpi_yoy": _date(core_cpi_yoy),
            "pce_yoy": _date(pce_yoy),
            "core_pce_yoy": _date(core_pce_yoy),
            "cpi_3m_annualized": _date(cpi_3m),
            "core_cpi_3m_annualized": _date(core_cpi_3m),
            "pce_3m_annualized": _date(pce_3m),
            "core_pce_3m_annualized": _date(core_pce_3m),
            "cpi_6m_annualized": _date(cpi_6m),
            "core_cpi_6m_annualized": _date(core_cpi_6m),
            "pce_6m_annualized": _date(pce_6m),
            "core_pce_6m_annualized": _date(core_pce_6m),
            "cpi_mom": _date(cpi_raw),
            "core_cpi_mom": _date(core_cpi_raw),
            "pce_mom": _date(pce_raw),
            "core_pce_mom": _date(core_pce_raw),
            "core_cpi_pce_wedge": _date(core_wedge_series),
        },
        "latest_date": _latest_date(cpi_yoy, core_cpi_yoy, pce_yoy, core_pce_yoy),
        "note": "三类指数均为季调月频；3M 年化=(Xt/Xt-3)^4-1，6M 年化=(Xt/Xt-6)^2-1，严格按自然月匹配；核心 CPI 与核心 PCE 楔差按共同参考月计算。",
    }

    real_slope_10s5s = _spread_points(raw.get("DFII10", []), raw.get("DFII5", []))
    fwd_minus_be10 = _spread_points(raw.get("T5YIFR", []), raw.get("T10YIE", []))
    real_rates = {
        "nominal10": _value(raw.get("DGS10", [])),
        "real5": _value(raw.get("DFII5", [])),
        "real10": _value(raw.get("DFII10", [])),
        "real_slope_10s5s": _value(real_slope_10s5s),
        "breakeven10": _value(raw.get("T10YIE", [])),
        "forward_5y5y": _value(raw.get("T5YIFR", [])),
        "forward_minus_be10": _value(fwd_minus_be10),
        "real_policy": _value(real_policy_points),
        "change_1m": {
            "nominal10": _delta(raw.get("DGS10", []), 21),
            "real5": _delta(raw.get("DFII5", []), 21),
            "real10": _delta(raw.get("DFII10", []), 21),
            "real_slope_10s5s": _delta(real_slope_10s5s, 21),
            "breakeven10": _delta(raw.get("T10YIE", []), 21),
            "forward_5y5y": _delta(raw.get("T5YIFR", []), 21),
            "real_policy": _delta(real_policy_points, 1),
        },
        "percentiles": {
            "nominal10": _percentile(raw.get("DGS10", [])),
            "real5": _percentile(raw.get("DFII5", [])),
            "real10": _percentile(raw.get("DFII10", [])),
            "breakeven10": _percentile(raw.get("T10YIE", [])),
            "forward_5y5y": _percentile(raw.get("T5YIFR", [])),
            "real_policy": _percentile(real_policy_points),
        },
        "as_of": {
            "nominal10": _date(raw.get("DGS10", [])),
            "real5": _date(raw.get("DFII5", [])),
            "real10": _date(raw.get("DFII10", [])),
            "real_slope_10s5s": _date(real_slope_10s5s),
            "breakeven10": _date(raw.get("T10YIE", [])),
            "forward_5y5y": _date(raw.get("T5YIFR", [])),
            "real_policy": _date(real_policy_points),
        },
        "latest_date": _latest_date(
            raw.get("DGS10", []),
            raw.get("DFII5", []),
            raw.get("DFII10", []),
            raw.get("T10YIE", []),
            raw.get("T5YIFR", []),
            real_policy_points,
        ),
        "note": "实际政策利率仅为月频 FEDFUNDS 减同参考月核心 PCE 同比的事后近似；5Y/10Y TIPS 实际利率斜率按共同交易日计算；分位基于当前 12 年窗口。",
    }
    labor = {
        "unrate": _value(raw.get("UNRATE", [])),
        "sahm": _value(sahm_points),
        "claims_4wk": _value(claims_4wk),
        "continued_claims_4wk": _value(continued_4wk),
        "payroll_1m": _value(payroll_changes),
        "payroll_3m_avg": _value(payroll_3m),
        "payroll_6m_avg": _value(payroll_6m),
        "wage_yoy": _value(wage_yoy),
        "wage_3m_annualized": _value(wage_3m),
        "real_wage_yoy": _value(real_wage_yoy),
        "prime_epop": _value(prime_epop),
        "as_of": {
            "unrate": _date(raw.get("UNRATE", [])),
            "sahm": _date(sahm_points),
            "claims_4wk": _date(claims_4wk),
            "continued_claims_4wk": _date(continued_4wk),
            "payroll_1m": _date(payroll_changes),
            "payroll_3m_avg": _date(payroll_3m),
            "payroll_6m_avg": _date(payroll_6m),
            "wage_yoy": _date(wage_yoy),
            "wage_3m_annualized": _date(wage_3m),
            "real_wage_yoy": _date(real_wage_yoy),
            "prime_epop": _date(prime_epop),
        },
        "latest_date": _latest_date(
            raw.get("UNRATE", []),
            sahm_points,
            claims_4wk,
            continued_4wk,
            payroll_changes,
            wage_yoy,
            prime_epop,
        ),
        "description": (
            "Sahm 使用 FRED 官方 SAHMREALTIME；初请/续请为 4 周均值，非农为月增量及 3M/6M 均值；"
            "私营时薪同比与 3M 年化来自 CES0500000003，实际薪资同比为同参考月时薪同比减 CPI 同比；"
            "25–54 岁就业率（LNS12300060）剔除人口老龄化干扰。"
        ),
    }
    growth = {
        "gdp_saar": _value(raw.get("A191RL1Q225SBEA", [])),
        "cfnai_3m": _value(raw.get("CFNAIMA3", [])),
        "indpro_yoy": _value(indpro_yoy),
        "indpro_3m_annualized": _value(indpro_3m),
        "permits": _value(permit_raw),
        "permits_3m_avg": _value(permit_3m),
        "permits_yoy": _value(permit_yoy),
        "as_of": {
            "gdp_saar": _date(raw.get("A191RL1Q225SBEA", [])),
            "cfnai_3m": _date(raw.get("CFNAIMA3", [])),
            "indpro_yoy": _date(indpro_yoy),
            "indpro_3m_annualized": _date(indpro_3m),
            "permits": _date(permit_raw),
            "permits_3m_avg": _date(permit_3m),
            "permits_yoy": _date(permit_yoy),
        },
        "latest_date": _latest_date(
            raw.get("A191RL1Q225SBEA", []),
            raw.get("CFNAIMA3", []),
            indpro_yoy,
            permit_raw,
        ),
        "description": (
            "GDP 为官方季度环比折年率；CFNAIMA3 为官方 3 个月均线；INDPRO 工业产出同比与 3M 年化为 NBER 核心同步指标；"
            "PERMIT 为季调折年千套，反映地产领先周期。"
        ),
    }
    nfci_points = raw.get("NFCI", [])
    ig_bp = _scale_points(raw.get(CREDIT_SERIES["ig"], []), 100, 1)
    hy_bp = _scale_points(raw.get(CREDIT_SERIES["hy"], []), 100, 1)
    hy_ig_bp = _scale_points(
        _spread_points(raw.get(CREDIT_SERIES["hy"], []), raw.get(CREDIT_SERIES["ig"], [])),
        100,
        1,
    )
    baa10y_bp = _scale_points(raw.get("BAA10Y", []), 100, 1)
    credit = {
        "nfci": _value(nfci_points),
        "nfci_change_4w": _delta(nfci_points, 4),
        "nfci_percentile": _percentile(nfci_points),
        "spreads": {
            "ig": _credit_spread_stats("投资级 IG OAS", ig_bp),
            "hy": _credit_spread_stats("高收益 HY OAS", hy_bp),
            "hy_ig": _credit_spread_stats("HY-IG 信用分层", hy_ig_bp),
            "baa10y": _credit_spread_stats("Moody's Baa-10Y", baa10y_bp),
        },
        "as_of": {
            "nfci": _date(nfci_points),
            "nfci_change_4w": _date(nfci_points),
            "ig_oas": _date(ig_bp),
            "hy_oas": _date(hy_bp),
            "hy_ig": _date(hy_ig_bp),
            "baa10y": _date(baa10y_bp),
        },
        "latest_date": _latest_date(nfci_points, ig_bp, hy_bp, baa10y_bp),
        "description": (
            "NFCI 为周频金融条件指数（0 为历史均值）；ICE BofA IG/HY OAS 与 HY−IG 信用分层按共同交易日换算为基点（3 年窗口）；"
            "Moody's Baa−10Y 提供 12 年跨周期信用利差参照。"
        ),
    }

    net_points, reserve_points = _liquidity_series(
        raw.get("WALCL", []),
        raw.get("WDTGAL", []),
        raw.get("RRPONTSYD", []),
        raw.get("WRBWFRBL", []),
    )
    liq_decomp = _liquidity_decomposition(
        raw.get("WALCL", []),
        raw.get("WDTGAL", []),
        raw.get("RRPONTSYD", []),
        raw.get("WRBWFRBL", []),
        net_points,
    )
    liquidity = {
        "net_liquidity": _value(net_points),
        "reserves": _value(reserve_points),
        "net_liquidity_change_4w": _delta(net_points, 4),
        "net_liquidity_change_13w": _delta(net_points, 13),
        "reserves_change_4w": _delta(reserve_points, 4),
        "reserves_change_13w": _delta(reserve_points, 13),
        "components": liq_decomp["components"],
        "bridge_4w": liq_decomp["bridge_4w"],
        "bridge_13w": liq_decomp["bridge_13w"],
        "percentiles": {
            "net_liquidity": _percentile(net_points),
            "reserves": _percentile(reserve_points),
        },
        "as_of": {"net_liquidity": _date(net_points), "reserves": _date(reserve_points)},
        "sample": {
            "net_liquidity": _series_sample(net_points),
            "reserves": _series_sample(reserve_points),
        },
        "unit": "billion USD",
        "formula": "WALCL / 1000 - WDTGAL / 1000 - RRPONTSYD",
        "description": (
            "周频净流动性是代理量而非官方统计：WALCL 与 WDTGAL 由百万美元除以 1000，"
            "RRPONTSYD 原本为十亿美元。仅使用三者共同周三的 RRP 精确观测，不前向填充；"
            "分项桥接拆解 WALCL、TGA（反号）与 RRP（反号）对 4 周/13 周净变化的精确贡献。"
            "WRBWFRBL/1000 是独立准备金核对，不是净流动性公式的组成项。"
        ),
    }

    cfnai_value = growth["cfnai_3m"]
    cfnai_status = (
        "unknown"
        if cfnai_value is None
        else ("triggered" if cfnai_value < -0.7 else ("watch" if cfnai_value < -0.35 else "clear"))
    )
    sahm_value = labor["sahm"]
    sahm_status = (
        "unknown"
        if sahm_value is None
        else ("triggered" if sahm_value >= 0.5 else ("watch" if sahm_value >= 0.3 else "clear"))
    )
    indpro_val = growth["indpro_yoy"]
    indpro_status = (
        "unknown"
        if indpro_val is None
        else ("triggered" if indpro_val < 0.0 else ("watch" if indpro_val < 0.5 else "clear"))
    )
    curve_value = _value(spread_10y3m)
    curve_status = (
        "unknown"
        if curve_value is None
        else ("triggered" if curve_value < 0.0 else ("watch" if curve_value < 0.25 else "clear"))
    )
    hy_val = _value(hy_bp)
    hy_status = (
        "unknown"
        if hy_val is None
        else ("triggered" if hy_val >= 500.0 else ("watch" if hy_val >= 400.0 else "clear"))
    )
    recession_watch = [
        _watch_item(
            "sahm",
            "Sahm 规则",
            sahm_status,
            sahm_value,
            f"官方 SAHMREALTIME 为 {_format(sahm_value, 2, ' 个百分点')}。",
            _date(sahm_points),
            "≥0.50 触发、≥0.30 警惕；独立劳动力衰退证据，非衰退概率。",
            percentile=_percentile(sahm_points),
            delta_3m=_delta(sahm_points, 3),
            threshold_gap=round(sahm_value - 0.50, 2) if sahm_value is not None else None,
            unit="pp",
        ),
        _watch_item(
            "cfnai_3m",
            "CFNAI 三个月移动平均",
            cfnai_status,
            cfnai_value,
            f"官方 CFNAIMA3 为 {_format(cfnai_value, 2)}，0 为趋势中性。",
            _date(raw.get("CFNAIMA3", [])),
            "<-0.70 触发、<-0.35 警惕；综合实体活动独立证据，非衰退概率。",
            percentile=_percentile(raw.get("CFNAIMA3", [])),
            delta_3m=_delta(raw.get("CFNAIMA3", []), 3),
            threshold_gap=round(cfnai_value + 0.70, 2) if cfnai_value is not None else None,
            unit="",
        ),
        _watch_item(
            "indpro_yoy",
            "工业产出同比",
            indpro_status,
            indpro_val,
            f"INDPRO 工业产出同比为 {_format(indpro_val, 2, '%')}（3M 年化 {_format(growth['indpro_3m_annualized'], 2, '%')}）。",
            _date(indpro_yoy),
            "<0% 收缩触发、<0.5% 警惕；NBER 核心同步实体指标之一。",
            percentile=_percentile(indpro_yoy),
            delta_3m=_delta(indpro_yoy, 3),
            threshold_gap=round(indpro_val, 2) if indpro_val is not None else None,
            unit="%",
        ),
        _watch_item(
            "curve_10y3m",
            "10Y-3M 利差",
            curve_status,
            curve_value,
            f"DGS10−DGS3MO 共同交易日利差为 {_format(curve_value, 2, ' 个百分点')}。",
            _date(spread_10y3m),
            "<0 倒挂触发、<0.25 警惕；领先期不稳定，独立期限证据。",
            percentile=_percentile(spread_10y3m),
            delta_3m=_delta(spread_10y3m, 63),
            threshold_gap=round(curve_value, 2) if curve_value is not None else None,
            unit="pp",
        ),
        _watch_item(
            "hy_oas",
            "高收益债 HY OAS",
            hy_status,
            hy_val,
            f"ICE BofA HY OAS 为 {_format(hy_val, 0, ' bp')}（HY−IG 分层 {_format(_value(hy_ig_bp), 0, ' bp')}）。",
            _date(hy_bp),
            "≥500 bp 信用压力触发、≥400 bp 警惕；独立信用市场证据。",
            percentile=_percentile(hy_bp),
            delta_3m=_delta(hy_bp, 63),
            threshold_gap=round(hy_val - 500.0, 1) if hy_val is not None else None,
            unit="bp",
        ),
    ]

    cards = [
        _card("CFNAIMA3", raw.get("CFNAIMA3", []), back=1, delta_label="较上月"),
        _card(
            "PCEPILFE",
            core_pce_yoy,
            label="核心 PCE 同比",
            back=1,
            delta_label="较上月",
            unit="%",
        ),
        _card("UNRATE", raw.get("UNRATE", []), back=1, delta_label="较上月", decimals=1),
        _card(
            "DFEDTARU",
            target_mid_points,
            label="联邦基金目标区间中值",
            back=1,
            delta_label="较上次观测",
        ),
        _card("DFII10", raw.get("DFII10", []), back=21, delta_label="较1月前"),
        _card("NFCI", nfci_points, back=4, delta_label="较4周前"),
    ]
    cards = [card for card in cards if card]
    for card in cards:
        if card["id"] == "CFNAIMA3":
            card["percentile"] = _percentile(raw.get("CFNAIMA3", []))
            card["indpro_yoy"] = indpro_val
        elif card["id"] == "PCEPILFE":
            card["percentile"] = _percentile(core_pce_yoy)
            card["ann_3m"] = _value(core_pce_3m)
            card["ann_6m"] = _value(core_pce_6m)
            card["vs_target"] = inflation["core_pce_vs_target"]
        elif card["id"] == "UNRATE":
            card["percentile"] = _percentile(raw.get("UNRATE", []))
            card["sahm"] = sahm_value
            card["sahm_as_of"] = _date(sahm_points)
            card["prime_epop"] = labor["prime_epop"]
        elif card["id"] == "DFEDTARU":
            card.update(
                {
                    "target_lower": target_lower,
                    "target_upper": target_upper,
                    "effective": policy["effective"],
                    "effective_as_of": _date(raw.get("EFFR", [])),
                    "sofr_iorb_bp": policy["plumbing"]["sofr_iorb_bp"],
                }
            )
        elif card["id"] == "DFII10":
            card["percentile"] = _percentile(raw.get("DFII10", []))
            card["real5"] = real_rates["real5"]
            card["breakeven10"] = real_rates["breakeven10"]
        elif card["id"] == "NFCI":
            card["percentile"] = _percentile(nfci_points)
            card["hy_oas_bp"] = hy_val

    output_gap_data = macro_theory.output_gap_analysis(
        raw.get("GDPC1", []), raw.get("GDPPOT", [])
    )
    labor_slack_data = macro_theory.beveridge_and_labor_slack(
        raw.get("UNRATE", []),
        raw.get("NROU", []),
        raw.get("JTSJOR", []),
        raw.get("JTSJOL", []),
        raw.get("UNEMPLOY", []),
        raw.get("JTSQUR", []),
    )
    taylor_data = macro_theory.taylor_rule_analysis(
        raw.get("FEDFUNDS", []),
        raw.get("EFFR", []),
        core_pce_yoy,
        raw.get("UNRATE", []),
        raw.get("NROU", []),
        output_gap_data["series"]["output_gap"],
        raw.get("DGS1", []),
        raw.get("DGS2", []),
    )
    infl_struct_data = macro_theory.inflation_structure(
        core_pce_yoy,
        raw.get("CORESTICKM159SFRBATL", []),
        raw.get("CUSR0000SAH1", []),
        raw.get("CUSR0000SACL1E", []),
        raw.get("CUSR0000SASLE", []),
    )
    tp_fiscal_data = macro_theory.term_premium_and_fiscal(
        raw.get("DGS10", []),
        raw.get("THREEFYTP10", []),
        raw.get("GFDEGDQ188S", []),
        raw.get("FYFSGDA188S", []),
    )
    recession_spans = macro_theory.nber_recession_spans(raw.get("USREC", []))

    def sampled(series_id: str, years: int, max_points: int = 320) -> list[dict[str, Any]]:
        return _window(raw.get(series_id, []), years, max_points)

    curve_payload = {
        "current": curve_now,
        "one_month_ago": curve_last_month,
        "one_year_ago": curve_last_year,
        "snapshots": multi_curve["snapshots"],
        "shifts_bp": multi_curve["shifts_bp"],
        "spreads": [
            _curve_spread_stats("10Y-2Y", spread_10y2y),
            _curve_spread_stats("10Y-3M", spread_10y3m),
            _curve_spread_stats("30Y-5Y", spread_30y5y),
        ],
        "butterfly_2s5s10s": _credit_spread_stats("2s5s10s 蝶式", butterfly_2s5s10s),
        "spread_note": "全部由对应收益率在共同交易日计算；缺失期限保留为空，不跨期限补值。",
        "regime": curve_regime,
        "regime_3m": curve_regime_3m,
        "window_years": CURVE_WINDOW_YEARS,
        "as_of": curve_anchor,
        "one_month_ago_as_of": curve_last_month_anchor,
        "one_year_ago_as_of": curve_last_year_anchor,
    }
    framework_data = macro_theory.macro_framework_synthesis(
        growth=growth,
        output_gap=output_gap_data,
        inflation=inflation,
        infl_struct=infl_struct_data,
        labor=labor,
        labor_slack=labor_slack_data,
        taylor=taylor_data,
        term_premium=tp_fiscal_data,
        credit=credit,
        liquidity=liquidity,
        curve=curve_payload,
    )

    def _snap(points: list[dict[str, Any]], back: int = 1) -> dict[str, Any]:
        last = points[-1] if points else None
        prev = points[-1 - back] if len(points) > back else None
        return {
            "value": last["v"] if last else None,
            "delta": round(last["v"] - prev["v"], 3) if (last and prev) else None,
            "as_of": last["d"] if last else None,
        }

    eci_yoy = macro_theory._yoy_simple(raw.get("ECIALLCIV", []), 4)
    official_models = {
        "gdpnow": _snap(raw.get("GDPNOW", [])),
        "chauvet_piger_prob": _snap(raw.get("RECPROUSM156N", [])),
        "sloos_ci_tightening": _snap(raw.get("DRTSCILM", [])),
        "dallas_trimmed_pce": _snap(raw.get("PCETRIM12M159SFRBDAL", [])),
        "cleveland_median_cpi": _snap(raw.get("MEDCPIM158SFRBCLE", [])),
        "cleveland_trimmed_cpi": _snap(raw.get("TRMMEANCPIM158SFRBCLE", [])),
        "cleveland_exp_1y": _snap(raw.get("EXPINF1YR", [])),
        "michigan_1y": _snap(raw.get("MICH", [])),
        "eci_yoy": _snap(eci_yoy),
        "lmci_level": _snap(raw.get("FRBKCLMCILA", [])),
        "lmci_momentum": _snap(raw.get("FRBKCLMCIM", [])),
        "nfci_risk": _snap(raw.get("NFCIRISK", []), 4),
        "nfci_credit": _snap(raw.get("NFCICREDIT", []), 4),
        "nfci_leverage": _snap(raw.get("NFCILEVERAGE", []), 4),
        "stlfsi4": _snap(raw.get("STLFSI4", []), 4),
    }

    series_payload = {
        "yields": {
            "DGS3MO": sampled("DGS3MO", 12),
            "DGS1": sampled("DGS1", 12),
            "DGS2": sampled("DGS2", 12),
            "DGS5": sampled("DGS5", 12),
            "DGS7": sampled("DGS7", 12),
            "DGS10": sampled("DGS10", 12),
            "DGS20": sampled("DGS20", 12),
            "DGS30": sampled("DGS30", 12),
        },
        "inflation": {
            "cpi_yoy": _window(cpi_yoy, 12, 180),
            "core_cpi_yoy": _window(core_cpi_yoy, 12, 180),
            "pce_yoy": _window(pce_yoy, 12, 180),
            "core_pce_yoy": _window(core_pce_yoy, 12, 180),
            "cpi_3m_annualized": _window(cpi_3m, 12, 180),
            "core_cpi_3m_annualized": _window(core_cpi_3m, 12, 180),
            "pce_3m_annualized": _window(pce_3m, 12, 180),
            "core_pce_3m_annualized": _window(core_pce_3m, 12, 180),
            "cpi_6m_annualized": _window(cpi_6m, 12, 180),
            "core_cpi_6m_annualized": _window(core_cpi_6m, 12, 180),
            "pce_6m_annualized": _window(pce_6m, 12, 180),
            "core_pce_6m_annualized": _window(core_pce_6m, 12, 180),
            "core_wedge": _window(core_wedge_series, 12, 180),
            "sticky_core_cpi": _window(infl_struct_data["series"]["sticky_core_cpi"], 12, 180),
            "shelter_yoy": _window(infl_struct_data["series"]["shelter_yoy"], 12, 180),
            "core_goods_yoy": _window(infl_struct_data["series"]["core_goods_yoy"], 12, 180),
            "core_services_yoy": _window(infl_struct_data["series"]["core_services_yoy"], 12, 180),
            "services_minus_goods": _window(infl_struct_data["series"]["services_minus_goods"], 12, 180),
        },
        "labor": {
            "unrate": sampled("UNRATE", 12, 180),
            "nrou": _window(labor_slack_data["series"]["nrou"], 12, 180),
            "unemployment_gap": _window(labor_slack_data["series"]["unemployment_gap"], 12, 180),
            "sahm": sampled("SAHMREALTIME", 12, 180),
            "claims_4wk": _window(claims_4wk, 12, 340),
            "continued_claims_4wk": _window(continued_4wk, 12, 340),
            "payroll_change": _window(payroll_changes, 12, 180),
            "payroll_3m_avg": _window(payroll_3m, 12, 180),
            "payroll_6m_avg": _window(payroll_6m, 12, 180),
            "wage_yoy": _window(wage_yoy, 12, 180),
            "wage_3m_annualized": _window(wage_3m, 12, 180),
            "real_wage_yoy": _window(real_wage_yoy, 12, 180),
            "prime_epop": sampled("LNS12300060", 12, 180),
            "vu_ratio": _window(labor_slack_data["series"]["vu_ratio"], 12, 180),
            "quits_rate": _window(labor_slack_data["series"]["quits_rate"], 12, 180),
            "job_openings_rate": _window(labor_slack_data["series"]["job_openings_rate"], 12, 180),
        },
        "growth": {
            "gdp_saar": sampled("A191RL1Q225SBEA", 12, 56),
            "output_gap": _window(output_gap_data["series"]["output_gap"], 12, 56),
            "real_gdp_yoy": _window(output_gap_data["series"]["real_gdp_yoy"], 12, 56),
            "potential_gdp_yoy": _window(output_gap_data["series"]["potential_gdp_yoy"], 12, 56),
            "cfnai_3m": sampled("CFNAIMA3", 12, 160),
            "indpro_yoy": _window(indpro_yoy, 12, 180),
            "indpro_3m_annualized": _window(indpro_3m, 12, 180),
            "permits": sampled("PERMIT", 12, 180),
            "permits_3m_avg": _window(permit_3m, 12, 180),
            "permits_yoy": _window(permit_yoy, 12, 180),
        },
        "rates": {
            "nominal10": sampled("DGS10", 12, 340),
            "real5": sampled("DFII5", 12, 340),
            "real10": sampled("DFII10", 12, 340),
            "real_slope_10s5s": _window(real_slope_10s5s, 12, 340),
            "breakeven": sampled("T10YIE", 12, 340),
            "forward5y5y": sampled("T5YIFR", 12, 340),
            "real_policy": _window(real_policy_points, 12, 180),
            "term_premium_10y": _window(tp_fiscal_data["series"]["term_premium_10y"], 12, 340),
            "expected_path_10y": _window(tp_fiscal_data["series"]["expected_path_10y"], 12, 340),
        },
        "taylor": {
            "fedfunds": sampled("FEDFUNDS", 12, 180),
            "spread_1y_effr_bp": _window(taylor_data["market_pricing"]["series_1y"], 12, 340),
            "spread_2y_effr_bp": _window(taylor_data["market_pricing"]["series_2y"], 12, 340),
            "scenarios": {
                key: {
                    "balanced": _window(sc["series"]["balanced"], 12, 180),
                    "taylor_1993": _window(sc["series"]["taylor_1993"], 12, 180),
                    "inertial": _window(sc["series"]["inertial"], 12, 180),
                }
                for key, sc in taylor_data["scenarios"].items()
            },
        },
        "fiscal": {
            "debt_to_gdp": _window(tp_fiscal_data["fiscal"]["series"]["debt_to_gdp"], 12, 56),
            "deficit_to_gdp": _window(tp_fiscal_data["fiscal"]["series"]["deficit_to_gdp"], 12, 24),
        },
        "policy_corridor": policy_corridor_series,
        "curve_spreads": {
            "t10y2y": _window(spread_10y2y, 12, 340),
            "t10y3m": _window(spread_10y3m, 12, 340),
            "t30y5y": _window(spread_30y5y, 12, 340),
            "butterfly_2s5s10s": _window(butterfly_2s5s10s, 12, 340),
        },
        "credit": {
            "nfci": sampled("NFCI", 12, 340),
            "ig_oas_bp": _window(ig_bp, 3, 260),
            "hy_oas_bp": _window(hy_bp, 3, 260),
            "hy_ig_bp": _window(hy_ig_bp, 3, 260),
            "baa10y_bp": _window(baa10y_bp, 12, 340),
        },
        "liquidity": {
            "net_liquidity": _window(net_points, 12, 340),
            "reserves": _window(reserve_points, 12, 340),
            "walcl": _window(liq_decomp["series"]["walcl"], 12, 340),
            "tga": _window(liq_decomp["series"]["tga"], 12, 340),
            "rrp": _window(liq_decomp["series"]["rrp"], 12, 340),
        },
        "official": {
            "dallas_trimmed_pce": sampled("PCETRIM12M159SFRBDAL", 12, 180),
            "cleveland_median_cpi": sampled("MEDCPIM158SFRBCLE", 12, 180),
            "cleveland_trimmed_cpi": sampled("TRMMEANCPIM158SFRBCLE", 12, 180),
            "cleveland_exp_1y": sampled("EXPINF1YR", 12, 180),
            "michigan_1y": sampled("MICH", 12, 180),
            "eci_yoy": _window(eci_yoy, 12, 60),
            "lmci_level": sampled("FRBKCLMCILA", 12, 180),
            "lmci_momentum": sampled("FRBKCLMCIM", 12, 180),
            "sloos_ci_tightening": sampled("DRTSCILM", 12, 60),
            "chauvet_piger_prob": sampled("RECPROUSM156N", 12, 180),
            "nfci_risk": sampled("NFCIRISK", 12, 340),
            "nfci_credit": sampled("NFCICREDIT", 12, 340),
            "nfci_leverage": sampled("NFCILEVERAGE", 12, 340),
            "stlfsi4": sampled("STLFSI4", 12, 340),
        },
    }
    series_units = {
        "yields.DGS3MO": "%",
        "yields.DGS1": "%",
        "yields.DGS2": "%",
        "yields.DGS5": "%",
        "yields.DGS7": "%",
        "yields.DGS10": "%",
        "yields.DGS20": "%",
        "yields.DGS30": "%",
        "inflation.cpi_yoy": "% YoY",
        "inflation.core_cpi_yoy": "% YoY",
        "inflation.pce_yoy": "% YoY",
        "inflation.core_pce_yoy": "% YoY",
        "inflation.cpi_3m_annualized": "% annualized",
        "inflation.core_cpi_3m_annualized": "% annualized",
        "inflation.pce_3m_annualized": "% annualized",
        "inflation.core_pce_3m_annualized": "% annualized",
        "inflation.cpi_6m_annualized": "% annualized",
        "inflation.core_cpi_6m_annualized": "% annualized",
        "inflation.pce_6m_annualized": "% annualized",
        "inflation.core_pce_6m_annualized": "% annualized",
        "inflation.core_wedge": "pp (核心CPI−核心PCE)",
        "labor.unrate": "%",
        "labor.sahm": "百分点",
        "labor.claims_4wk": "人 (4 周均值)",
        "labor.continued_claims_4wk": "人 (4 周均值)",
        "labor.payroll_change": "千人 (月度增量)",
        "labor.payroll_3m_avg": "千人 (月增量 3 个月均值)",
        "labor.payroll_6m_avg": "千人 (月增量 6 个月均值)",
        "labor.wage_yoy": "% YoY",
        "labor.wage_3m_annualized": "% annualized",
        "labor.real_wage_yoy": "pp (时薪同比−CPI同比)",
        "labor.prime_epop": "% (25–54 岁就业率)",
        "growth.gdp_saar": "% SAAR",
        "growth.cfnai_3m": "index (官方 3 个月移动平均)",
        "growth.indpro_yoy": "% YoY",
        "growth.indpro_3m_annualized": "% annualized",
        "growth.permits": "千套 SAAR",
        "growth.permits_3m_avg": "千套 SAAR (3 个月均值)",
        "growth.permits_yoy": "% YoY",
        "rates.nominal10": "%",
        "rates.real5": "%",
        "rates.real10": "%",
        "rates.real_slope_10s5s": "pp (10Y−5Y TIPS)",
        "rates.breakeven": "%",
        "rates.forward5y5y": "%",
        "rates.real_policy": "% (FEDFUNDS−同月核心PCE同比)",
        "policy_corridor.target_upper": "%",
        "policy_corridor.target_lower": "%",
        "policy_corridor.effective": "%",
        "policy_corridor.sofr": "%",
        "policy_corridor.iorb": "%",
        "policy_corridor.sofr_iorb_bp": "bp (SOFR−IORB)",
        "curve_spreads.t10y2y": "% (10Y−2Y)",
        "curve_spreads.t10y3m": "% (10Y−3M)",
        "curve_spreads.t30y5y": "% (30Y−5Y)",
        "curve_spreads.butterfly_2s5s10s": "bp (2×5Y−2Y−10Y)",
        "credit.nfci": "index",
        "credit.ig_oas_bp": "bp",
        "credit.hy_oas_bp": "bp",
        "credit.hy_ig_bp": "bp (HY−IG)",
        "credit.baa10y_bp": "bp (Baa−10Y)",
        "liquidity.net_liquidity": "billion USD",
        "liquidity.reserves": "billion USD",
        "liquidity.walcl": "billion USD",
        "liquidity.tga": "billion USD",
        "liquidity.rrp": "billion USD",
    }

    return {
        "cards": cards,
        "curve": curve_payload,
        "real_rates": real_rates,
        "term_premium": {k: v for k, v in tp_fiscal_data.items() if k != "series"} | {
            "fiscal": {k: v for k, v in tp_fiscal_data["fiscal"].items() if k != "series"}
        },
        "inflation": inflation,
        "inflation_structure": {k: v for k, v in infl_struct_data.items() if k != "series"},
        "labor": labor,
        "labor_slack": {k: v for k, v in labor_slack_data.items() if k != "series"},
        "growth": growth,
        "output_gap": {k: v for k, v in output_gap_data.items() if k != "series"},
        "taylor": {
            **{k: v for k, v in taylor_data.items() if k not in ("scenarios", "market_pricing")},
            "scenarios": {
                key: {k: v for k, v in sc.items() if k != "series"}
                for key, sc in taylor_data["scenarios"].items()
            },
            "market_pricing": {
                k: v for k, v in taylor_data["market_pricing"].items()
                if k not in ("series_1y", "series_2y")
            },
        },
        "cycle": cycle,
        "policy": policy,
        "credit": credit,
        "liquidity": liquidity,
        "recession_watch": recession_watch,
        "recession_spans": recession_spans,
        "official_models": official_models,
        "framework": framework_data,
        "series": series_payload,
        "series_units": series_units,
        "as_of": _latest_date(
            *(pts for sid, pts in raw.items() if sid not in ("GDPPOT", "NROU"))
        ),
        "source": "FRED",
        "source_metadata": FRED_SOURCE_METADATA,
        "data_note": "各序列发布频率、参考期、修订机制与发布时滞不同；最新值可能随后修订。",
    }


def cached_overview() -> dict[str, Any] | None:
    """读取最近一次持久化的宏观总览，用于上游不可用时的降级展示。"""
    return cache.read_stale(OVERVIEW_CACHE_KEY)


def cached_series(series_id: str, years: int = 1) -> list[dict[str, Any]] | None:
    """读取已落盘的序列（不限 TTL），用于卡片先展示再后台刷新。"""
    value = cache.read_stale(series_key(series_id, years))
    return value if isinstance(value, list) and value else None


async def macro_overview() -> dict[str, Any]:
    async def factory() -> dict[str, Any]:
        semaphore = asyncio.Semaphore(10)

        async def one(series_id: str) -> tuple[str, list[dict[str, Any]]]:
            async with semaphore:
                try:
                    return series_id, await series_raw(
                        series_id, years=overview_window(series_id)
                    )
                except Exception as exc:
                    logger.warning("FRED %s failed: %s", series_id, exc)
                    return series_id, []

        raw = dict(await asyncio.gather(*(one(series_id) for series_id in MACRO_OVERVIEW_SERIES)))
        return _overview_payload(raw)

    payload = await cache.get_swr(
        OVERVIEW_CACHE_KEY, OVERVIEW_CACHE_TTL, factory, persist=True
    )
    response = dict(payload)
    response["_cache"] = {
        "key": OVERVIEW_CACHE_KEY,
        "ttl": OVERVIEW_CACHE_TTL,
        **cache.metadata(OVERVIEW_CACHE_KEY, OVERVIEW_CACHE_TTL),
    }
    return response
