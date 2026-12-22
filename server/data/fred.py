from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta
from typing import Any

from server.config import (
    CACHE_DIR,
    FRED_HEADERS,
    FRED_SOURCE_METADATA,
    MACRO_OVERVIEW_SERIES,
    MACRO_SERIES,
)
from server.data.cache import JsonCache
from server.data.http import UpstreamError, client_for

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
http = client_for("fred")
BASE = "https://fred.stlouisfed.org/graph/fredgraph.csv"

# 同比期数：日频约一年交易日、周频 52 周、月频 12 个月、季频 4 个季度。
YOY_PERIODS = {"d": 252, "w": 52, "m": 12, "q": 4}
CURVE_WINDOW_YEARS = 12
OVERVIEW_CACHE_KEY = "macro:overview:v11"
OVERVIEW_CACHE_TTL = 300
CURVE_TERMS = (
    ("3M", "DGS3MO"),
    ("2Y", "DGS2"),
    ("5Y", "DGS5"),
    ("10Y", "DGS10"),
    ("30Y", "DGS30"),
)

# FRED 不可达时先快速熔断，避免每次页面请求都等满超时。
_SEM = asyncio.Semaphore(6)
_BREAKER_LIMIT = 4
_BREAKER_COOLDOWN = 180.0
_breakers = {"failures": 0, "down_until": 0.0}


def _note_failure() -> None:
    _breakers["failures"] += 1
    if _breakers["failures"] >= _BREAKER_LIMIT:
        _breakers["down_until"] = time.time() + _BREAKER_COOLDOWN
        _breakers["failures"] = 0
        logger.info("FRED circuit open for %.0fs", _BREAKER_COOLDOWN)


def _note_success() -> None:
    _breakers["failures"] = 0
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
                    timeout=8,
                    retries=0,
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


def _mom(points: list[dict[str, Any]]) -> float | None:
    """最新一期环比百分比。"""
    if len(points) < 2:
        return None
    previous = points[-2]["v"]
    latest = points[-1]["v"]
    if previous <= 0:
        return None
    return round((latest / previous - 1) * 100, 2)


def _yoy(points: list[dict[str, Any]], periods: int = 12) -> list[dict[str, Any]]:
    """按观测期数计算同比百分比，不使用未来观测或缺失值填充。"""
    if len(points) <= periods:
        return []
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


def _annualized_3m(points: list[dict[str, Any]]) -> float | None:
    """季调月频指数的 3 个月年化增速：(Xt/Xt-3)^4-1。"""
    if len(points) < 4:
        return None
    latest = points[-1]["v"]
    base = points[-4]["v"]
    if base <= 0 or latest < 0:
        return None
    return round(((latest / base) ** 4 - 1) * 100, 2)


def _annualized_3m_series(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result = []
    for index in range(3, len(points)):
        latest = points[index]["v"]
        base = points[index - 3]["v"]
        if base <= 0 or latest < 0:
            continue
        result.append(
            {
                "d": points[index]["d"],
                "v": round(((latest / base) ** 4 - 1) * 100, 2),
            }
        )
    return result


def _sample(points: list[dict[str, Any]], max_points: int = 280) -> list[dict[str, Any]]:
    """等距抽样并严格保留首尾，返回不超过 max_points 个点。"""
    if len(points) <= max_points:
        return points
    if max_points <= 1:
        return points[-1:]
    step = (len(points) - 1) / (max_points - 1)
    indices = sorted({int(round(index * step)) for index in range(max_points)})
    indices[-1] = len(points) - 1
    return [points[index] for index in indices]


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
    core_cpi_yoy: list[dict[str, Any]],
    months: int = 36,
) -> dict[str, Any]:
    """按月份对齐 CFNAI 3M 与核心 CPI 同比，输出最近 36 个月的环境轨迹。"""
    cfnai_map = {
        str(point["d"])[:7]: point["v"]
        for point in cfnai_3m
        if point.get("v") is not None
    }
    cpi_map = {
        str(point["d"])[:7]: point["v"]
        for point in core_cpi_yoy
        if point.get("v") is not None
    }
    common = sorted(set(cfnai_map) & set(cpi_map))[-max(1, int(months)):]
    trail = [
        {
            "date": f"{month}-01",
            "x": round(cfnai_map[month], 3),
            "y": round(cpi_map[month], 3),
        }
        for month in common
    ]
    current = trail[-1] if trail else None
    phase, label = _cycle_phase(
        current["x"] if current else None,
        current["y"] if current else None,
    )
    detail = (
        f"增长动能 CFNAI 3M {current['x']:+.2f}（0 为趋势中性），"
        f"核心 CPI 同比 {current['y']:.2f}%（2% 为参考）；"
        f"当前环境归类为{label}。轨迹用于组织信息，不是周期预测。"
        if current
        else "CFNAI 3M 与核心 CPI 同比缺少共同月份，暂无法定位周期。"
    )
    return {
        "phase": phase,
        "label": label,
        "current": current,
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


def _curve_spread_stats(name: str, points: list[dict[str, Any]]) -> dict[str, Any]:
    latest = _last(points)
    if not latest:
        return {
            "name": name,
            "current": None,
            "change_1y": None,
            "inverted": None,
            "as_of": None,
        }
    target = (
        datetime.strptime(latest["d"], "%Y-%m-%d") - timedelta(days=365)
    ).strftime("%Y-%m-%d")
    prior = _point_on_or_before(points, target)
    return {
        "name": name,
        "current": round(latest["v"], 3),
        "change_1y": round(latest["v"] - prior["v"], 3) if prior else None,
        "inverted": latest["v"] < 0,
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
) -> dict[str, Any]:
    return {
        "id": watch_id,
        "label": label,
        "status": status,
        "tone": _tone(status),
        "value": value,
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
    cycle = _cycle_analysis(raw.get("CFNAIMA3", []), core_cpi_yoy)

    sahm_points = raw.get("SAHMREALTIME", [])
    claims_4wk = _claims_4wk(raw.get("ICSA", []))
    payroll_changes = _payroll_changes(raw.get("PAYEMS", []))
    payroll_3m = _rolling_mean(payroll_changes, 3)
    permit_3m = _rolling_mean(raw.get("PERMIT", []), 3)
    real_policy_points = _real_policy_series(raw.get("FEDFUNDS", []), core_pce_yoy)

    spread_10y2y = _spread_points(raw.get("DGS10", []), raw.get("DGS2", []))
    spread_10y3m = _spread_points(raw.get("DGS10", []), raw.get("DGS3MO", []))
    curve_now, curve_anchor = _curve_snapshot(raw)
    prior_target = (
        (datetime.strptime(curve_anchor, "%Y-%m-%d") - timedelta(days=365)).strftime("%Y-%m-%d")
        if curve_anchor
        else None
    )
    curve_last_year, curve_last_year_anchor = _curve_snapshot(raw, prior_target)
    curve_regime = _curve_regime(raw.get("DGS10", []), raw.get("DGS2", []), 21)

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
    policy_corridor_series = {
        "target_upper": _window(target_upper_points, 5, 320),
        "target_lower": _window(target_lower_points, 5, 320),
        "effective": _window(raw.get("EFFR", []), 5, 320),
        "sofr": _window(raw.get("SOFR", []), 5, 320),
        "iorb": _window(raw.get("IORB", []), 5, 320),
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
        "note": "目标区间来自 DFEDTARU/DFEDTARL；EFFR、SOFR、IORB 为官方发布值。目标中值仅用于展示区间位置。",
    }

    inflation = {
        "cpi_yoy": _value(cpi_yoy),
        "core_cpi_yoy": _value(core_cpi_yoy),
        "pce_yoy": _value(pce_yoy),
        "core_pce_yoy": _value(core_pce_yoy),
        "cpi_3m_annualized": _annualized_3m(cpi_raw),
        "core_cpi_3m_annualized": _annualized_3m(core_cpi_raw),
        "pce_3m_annualized": _annualized_3m(pce_raw),
        "core_pce_3m_annualized": _annualized_3m(core_pce_raw),
        "pce_mom": _mom(pce_raw),
        "core_pce_mom": _mom(core_pce_raw),
        "as_of": {
            "cpi_yoy": _date(cpi_yoy),
            "core_cpi_yoy": _date(core_cpi_yoy),
            "pce_yoy": _date(pce_yoy),
            "core_pce_yoy": _date(core_pce_yoy),
            "cpi_3m_annualized": _date(cpi_3m),
            "core_cpi_3m_annualized": _date(core_cpi_3m),
            "pce_3m_annualized": _date(pce_3m),
            "core_pce_3m_annualized": _date(core_pce_3m),
            "pce_mom": _date(pce_raw),
            "core_pce_mom": _date(core_pce_raw),
        },
        "latest_date": _latest_date(cpi_yoy, core_cpi_yoy, pce_yoy, core_pce_yoy),
        "note": "三类指数均为季调月频；3 个月年化=(Xt/Xt-3)^4-1，与同比并列展示，不相互替代。",
    }
    real_rates = {
        "nominal10": _value(raw.get("DGS10", [])),
        "real10": _value(raw.get("DFII10", [])),
        "breakeven10": _value(raw.get("T10YIE", [])),
        "forward_5y5y": _value(raw.get("T5YIFR", [])),
        "real_policy": _value(real_policy_points),
        "change_1m": {
            "nominal10": _delta(raw.get("DGS10", []), 21),
            "real10": _delta(raw.get("DFII10", []), 21),
            "breakeven10": _delta(raw.get("T10YIE", []), 21),
            "forward_5y5y": _delta(raw.get("T5YIFR", []), 21),
            "real_policy": _delta(real_policy_points, 1),
        },
        "as_of": {
            "nominal10": _date(raw.get("DGS10", [])),
            "real10": _date(raw.get("DFII10", [])),
            "breakeven10": _date(raw.get("T10YIE", [])),
            "forward_5y5y": _date(raw.get("T5YIFR", [])),
            "real_policy": _date(real_policy_points),
        },
        "latest_date": _latest_date(
            raw.get("DGS10", []),
            raw.get("DFII10", []),
            raw.get("T10YIE", []),
            raw.get("T5YIFR", []),
            real_policy_points,
        ),
        "note": "实际政策利率仅为月频 FEDFUNDS 减同参考月核心 PCE 同比的事后近似；正负不直接等同于政策偏紧或偏松。日频变化按 21 个观测计算。",
    }
    labor = {
        "unrate": _value(raw.get("UNRATE", [])),
        "sahm": _value(sahm_points),
        "claims_4wk": _value(claims_4wk),
        "payroll_1m": _value(payroll_changes),
        "payroll_3m_avg": _value(payroll_3m),
        "as_of": {
            "unrate": _date(raw.get("UNRATE", [])),
            "sahm": _date(sahm_points),
            "claims_4wk": _date(claims_4wk),
            "payroll_1m": _date(payroll_changes),
            "payroll_3m_avg": _date(payroll_3m),
        },
        "latest_date": _latest_date(raw.get("UNRATE", []), sahm_points, claims_4wk, payroll_changes),
        "description": "Sahm 使用 FRED 官方 SAHMREALTIME；初请为 4 周均值，非农为月增量及其 3 个月均值。",
    }
    growth = {
        "gdp_saar": _value(raw.get("A191RL1Q225SBEA", [])),
        "cfnai_3m": _value(raw.get("CFNAIMA3", [])),
        "permits": _value(raw.get("PERMIT", [])),
        "permits_3m_avg": _value(permit_3m),
        "as_of": {
            "gdp_saar": _date(raw.get("A191RL1Q225SBEA", [])),
            "cfnai_3m": _date(raw.get("CFNAIMA3", [])),
            "permits": _date(raw.get("PERMIT", [])),
            "permits_3m_avg": _date(permit_3m),
        },
        "latest_date": _latest_date(
            raw.get("A191RL1Q225SBEA", []), raw.get("CFNAIMA3", []), raw.get("PERMIT", [])
        ),
        "description": "GDP 为官方季度环比折年率；CFNAIMA3 为官方三个月移动平均；PERMIT 为季调折年千套。",
    }
    nfci_points = raw.get("NFCI", [])
    credit = {
        "nfci": _value(nfci_points),
        "nfci_change_4w": _delta(nfci_points, 4),
        "as_of": {
            "nfci": _date(nfci_points),
            "nfci_change_4w": _date(nfci_points),
        },
        "latest_date": _date(nfci_points),
        "description": "NFCI 为周频金融条件指数，4 周变化按四个周度观测计算；不再作为衰退触发项。",
    }

    net_points, reserve_points = _liquidity_series(
        raw.get("WALCL", []),
        raw.get("WDTGAL", []),
        raw.get("RRPONTSYD", []),
        raw.get("WRBWFRBL", []),
    )
    liquidity = {
        "net_liquidity": _value(net_points),
        "reserves": _value(reserve_points),
        "net_liquidity_change_4w": _delta(net_points, 4),
        "net_liquidity_change_13w": _delta(net_points, 13),
        "reserves_change_4w": _delta(reserve_points, 4),
        "reserves_change_13w": _delta(reserve_points, 13),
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
            "因此缺失日频 RRP 会减少周度样本。WRBWFRBL/1000 是独立准备金核对，"
            "不是净流动性公式的组成项。各序列会计口径、修订与发布时间不同，4 周/13 周变化按共同样本周数计算。"
        ),
    }

    cfnai_value = growth["cfnai_3m"]
    cfnai_status = (
        "unknown" if cfnai_value is None else ("triggered" if cfnai_value < -0.7 else "clear")
    )
    sahm_value = labor["sahm"]
    if sahm_value is None:
        sahm_status = "unknown"
    else:
        sahm_status = "triggered" if sahm_value >= 0.5 else "clear"
    curve_value = _value(spread_10y3m)
    if curve_value is None:
        curve_status = "unknown"
    else:
        curve_status = "triggered" if curve_value < 0 else "clear"
    recession_watch = [
        _watch_item(
            "sahm",
            "Sahm 规则",
            sahm_status,
            sahm_value,
            f"官方 SAHMREALTIME 为 {_format(sahm_value, 2, ' 个百分点')}。",
            _date(sahm_points),
            "≥0.50 为官方规则阈值；这是一项独立证据，不是衰退概率或确定预测。",
        ),
        _watch_item(
            "cfnai_3m",
            "CFNAI 三个月移动平均",
            cfnai_status,
            cfnai_value,
            f"官方 CFNAIMA3 为 {_format(cfnai_value, 2)}，0 为趋势中性。",
            _date(raw.get("CFNAIMA3", [])),
            "<-0.70 为历史衰退观察阈值；这是一项独立证据，不是衰退概率或确定预测。",
        ),
        _watch_item(
            "curve_10y3m",
            "10Y-3M 利差",
            curve_status,
            curve_value,
            f"DGS10-DGS3MO 共同交易日利差为 {_format(curve_value, 2, ' 个百分点')}。",
            _date(spread_10y3m),
            "<0 表示期限利差倒挂；领先期不稳定，这是一项独立证据而非确定预测。",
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
        if card["id"] == "UNRATE":
            card["sahm"] = sahm_value
            card["sahm_as_of"] = _date(sahm_points)
        elif card["id"] == "DFEDTARU":
            card.update(
                {
                    "target_lower": target_lower,
                    "target_upper": target_upper,
                    "effective": policy["effective"],
                    "effective_as_of": _date(raw.get("EFFR", [])),
                }
            )

    def sampled(series_id: str, years: int, max_points: int = 280) -> list[dict[str, Any]]:
        return _window(raw.get(series_id, []), years, max_points)

    series_payload = {
        "yields": {
            "DGS3MO": sampled("DGS3MO", 5),
            "DGS2": sampled("DGS2", 5),
            "DGS5": sampled("DGS5", 5),
            "DGS10": sampled("DGS10", 5),
            "DGS30": sampled("DGS30", 5),
        },
        "inflation": {
            "cpi_yoy": _window(cpi_yoy, 10, 160),
            "core_cpi_yoy": _window(core_cpi_yoy, 10, 160),
            "pce_yoy": _window(pce_yoy, 10, 160),
            "core_pce_yoy": _window(core_pce_yoy, 10, 160),
            "cpi_3m_annualized": _window(cpi_3m, 10, 160),
            "core_cpi_3m_annualized": _window(core_cpi_3m, 10, 160),
            "pce_3m_annualized": _window(pce_3m, 10, 160),
            "core_pce_3m_annualized": _window(core_pce_3m, 10, 160),
        },
        "labor": {
            "unrate": sampled("UNRATE", 10, 160),
            "sahm": sampled("SAHMREALTIME", 10, 160),
            "claims_4wk": _window(claims_4wk, 10, 320),
            "payroll_change": _window(payroll_changes, 10, 160),
            "payroll_3m_avg": _window(payroll_3m, 10, 160),
        },
        "growth": {
            "gdp_saar": sampled("A191RL1Q225SBEA", 12, 48),
            "cfnai_3m": sampled("CFNAIMA3", 10, 120),
            "permits": sampled("PERMIT", 10, 160),
            "permits_3m_avg": _window(permit_3m, 10, 160),
        },
        "rates": {
            "nominal10": sampled("DGS10", 10, 320),
            "real10": sampled("DFII10", 10, 320),
            "breakeven": sampled("T10YIE", 10, 320),
            "forward5y5y": sampled("T5YIFR", 10, 320),
            "real_policy": _window(real_policy_points, 10, 160),
        },
        "policy_corridor": policy_corridor_series,
        "curve_spreads": {
            "t10y2y": _window(spread_10y2y, 10, 320),
            "t10y3m": _window(spread_10y3m, 10, 320),
        },
        "credit": {"nfci": sampled("NFCI", 10, 320)},
        "liquidity": {
            "net_liquidity": _window(net_points, 10, 320),
            "reserves": _window(reserve_points, 10, 320),
        },
    }
    series_units = {
        "yields.DGS3MO": "%",
        "yields.DGS2": "%",
        "yields.DGS5": "%",
        "yields.DGS10": "%",
        "yields.DGS30": "%",
        "inflation.cpi_yoy": "% YoY",
        "inflation.core_cpi_yoy": "% YoY",
        "inflation.pce_yoy": "% YoY",
        "inflation.core_pce_yoy": "% YoY",
        "inflation.cpi_3m_annualized": "% annualized",
        "inflation.core_cpi_3m_annualized": "% annualized",
        "inflation.pce_3m_annualized": "% annualized",
        "inflation.core_pce_3m_annualized": "% annualized",
        "labor.unrate": "%",
        "labor.sahm": "百分点",
        "labor.claims_4wk": "人 (4 周均值)",
        "labor.payroll_change": "千人 (月度增量)",
        "labor.payroll_3m_avg": "千人 (月增量 3 个月均值)",
        "growth.gdp_saar": "% SAAR",
        "growth.cfnai_3m": "index (官方 3 个月移动平均)",
        "growth.permits": "千套 SAAR",
        "growth.permits_3m_avg": "千套 SAAR (3 个月均值)",
        "rates.nominal10": "%",
        "rates.real10": "%",
        "rates.breakeven": "%",
        "rates.forward5y5y": "%",
        "rates.real_policy": "% (FEDFUNDS-同月核心PCE同比)",
        "policy_corridor.target_upper": "%",
        "policy_corridor.target_lower": "%",
        "policy_corridor.effective": "%",
        "policy_corridor.sofr": "%",
        "policy_corridor.iorb": "%",
        "curve_spreads.t10y2y": "% (10Y-2Y)",
        "curve_spreads.t10y3m": "% (10Y-3M)",
        "credit.nfci": "index",
        "liquidity.net_liquidity": "billion USD",
        "liquidity.reserves": "billion USD",
    }

    return {
        "cards": cards,
        "curve": {
            "current": curve_now,
            "one_year_ago": curve_last_year,
            "spreads": [
                _curve_spread_stats("10Y-2Y", spread_10y2y),
                _curve_spread_stats("10Y-3M", spread_10y3m),
            ],
            "spread_note": "全部由对应收益率在共同交易日计算；缺失期限保留为空，不跨期限补值。",
            "regime": curve_regime,
            "window_years": CURVE_WINDOW_YEARS,
            "as_of": curve_anchor,
            "one_year_ago_as_of": curve_last_year_anchor,
        },
        "real_rates": real_rates,
        "inflation": inflation,
        "labor": labor,
        "growth": growth,
        "cycle": cycle,
        "policy": policy,
        "credit": credit,
        "liquidity": liquidity,
        "recession_watch": recession_watch,
        "series": series_payload,
        "series_units": series_units,
        "as_of": _latest_date(*raw.values()),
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
        semaphore = asyncio.Semaphore(5)

        async def one(series_id: str) -> tuple[str, list[dict[str, Any]]]:
            async with semaphore:
                try:
                    return series_id, await series_raw(series_id, years=CURVE_WINDOW_YEARS)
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
