from __future__ import annotations

import asyncio
import math
import statistics
from bisect import bisect_right
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
from fastapi import APIRouter

from server.config import CACHE_DIR, CREDIT_SERIES, MAG7
from server.data import cboe, eastmoney, edgar, fred, hub, nasdaq, tencent, yahoo
from server.data.cache import JsonCache
from server.data.clock import live_ttl

router = APIRouter(prefix="/api/signals", tags=["signals"])
cache = JsonCache(CACHE_DIR)
ET = ZoneInfo("America/New_York")

SECTOR_MAP = {
    "Technology": "信息技术",
    "Information Technology": "信息技术",
    "Communication Services": "信息技术",
    "Health Care": "医疗保健",
    "Healthcare": "医疗保健",
    "Consumer Staples": "必需消费",
    "Consumer Discretionary": "可选消费",
    "Financials": "金融",
    "Industrials": "工业",
    "Energy": "能源",
    "Materials": "原材料",
    "Utilities": "公用事业",
    "Real Estate": "房地产",
    "信息技术": "信息技术",
    "金融": "金融",
    "能源": "能源",
    "工业": "工业",
    "原材料": "原材料",
    "公用事业": "公用事业",
    "房地产": "房地产",
    "可选消费": "可选消费",
    "必需消费": "必需消费",
    "日常消费品": "必需消费",
    "医疗保健": "医疗保健",
    "通信服务": "信息技术",
}

SECTOR_RULES = (
    ("信息技术", ("semiconductor", "computer", "software", "electronic", "information technology", "communication", "media", "internet", "technology", "信息技术", "通信")),
    ("医疗保健", ("health", "medical", "drug", "biotech", "pharmaceutical", "diagnostic", "life science", "医疗", "生物", "制药")),
    ("必需消费", ("food", "beverage", "tobacco", "household", "consumer staples", "grocery", "confection", "日常消费", "必需消费", "食品", "饮料")),
    ("可选消费", ("retail", "auto", "hotel", "restaurant", "apparel", "consumer discretionary", "travel", "leisure", "homebuild", "可选消费", "零售", "汽车", "酒店")),
    ("金融", ("bank", "insurance", "financial", "capital market", "credit", "mortgage", "金融", "银行", "保险")),
    ("能源", ("oil", "gas", "energy", "coal", "petroleum", "能源", "石油", "天然气")),
    ("工业", ("aerospace", "defense", "industrial", "machinery", "transport", "construction", "airline", "railroad", "logistics", "工业", "航空", "国防", "机械")),
    ("原材料", ("chemical", "metal", "mining", "materials", "steel", "gold", "copper", "原材料", "化工", "金属", "矿业")),
    ("公用事业", ("utilit", "electric", "water", "公用事业", "电力")),
    ("房地产", ("reit", "real estate", "房地产", "地产")),
)

DEFENSIVE_SECTORS = {"医疗保健", "必需消费", "公用事业"}
FACTOR_ETFS = {
    "NOBL": "红利贵族",
    "MTUM": "动量",
    "RSP": "标普等权",
    "SPY": "标普 500",
    "IWM": "罗素 2000",
}
MINER_ETFS = {"GDX": "黄金矿业", "GDXJ": "初级黄金矿业", "COPX": "铜矿股"}
ENERGY_ETFS = {"XLE": "能源 XLE", "GDX": "黄金矿业 GDX", "COPX": "铜矿股 COPX", "XME": "金属矿业 XME"}
GOLD_BASKET = {"GLD": "黄金 GLD", "TLT": "20 年美债 TLT", "GDX": "黄金矿业 GDX"}
CREDIT_MIN_SAMPLE = 60
CREDIT_MAX_BASELINE_GAP_DAYS = 10


def _median(values: list[float]) -> float | None:
    clean = [value for value in values if value is not None and math.isfinite(value)]
    return round(statistics.median(clean), 2) if clean else None


def _mean(values: list[float]) -> float | None:
    clean = [value for value in values if value is not None and math.isfinite(value)]
    return round(sum(clean) / len(clean), 2) if clean else None


def _percentile_rank(values: list[float], current: float | None) -> float | None:
    clean = sorted(value for value in values if value is not None and math.isfinite(value))
    if not clean or current is None:
        return None
    return round(sum(1 for value in clean if value <= current) / len(clean) * 100, 1)


def _credit_bp_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_date: dict[date, float] = {}
    for point in points:
        try:
            day = datetime.strptime(str(point.get("d"))[:10], "%Y-%m-%d").date()
            value = float(point.get("v")) * 100
        except (TypeError, ValueError):
            continue
        if math.isfinite(value):
            by_date[day] = value
    return [
        {"d": day.isoformat(), "v": round(by_date[day], 2)}
        for day in sorted(by_date)
    ]


def _change_from_baseline(
    points: list[dict[str, Any]],
    dates: list[date],
    anchor: date,
    days: int,
    max_gap: int,
) -> float | None:
    target = anchor - timedelta(days=days)
    index = bisect_right(dates, target) - 1
    if index < 0 or (target - dates[index]).days > max_gap:
        return None
    current_index = bisect_right(dates, anchor) - 1
    if current_index < 0 or current_index == index:
        return None
    return round(points[current_index]["v"] - points[index]["v"], 2)


def _calendar_day_change(
    points: list[dict[str, Any]],
    days: int,
    max_gap: int = CREDIT_MAX_BASELINE_GAP_DAYS,
) -> float | None:
    if not points:
        return None
    dates = [datetime.strptime(point["d"], "%Y-%m-%d").date() for point in points]
    return _change_from_baseline(points, dates, dates[-1], days, max_gap)


def _calendar_day_change_series(
    points: list[dict[str, Any]],
    days: int = 30,
    max_gap: int = CREDIT_MAX_BASELINE_GAP_DAYS,
) -> list[dict[str, Any]]:
    dates = [datetime.strptime(point["d"], "%Y-%m-%d").date() for point in points]
    result = []
    for index, anchor in enumerate(dates):
        change = _change_from_baseline(points, dates, anchor, days, max_gap)
        if change is not None:
            result.append({"d": points[index]["d"], "v": change})
    return result


def _credit_summary(points: list[dict[str, Any]]) -> dict[str, Any]:
    if not points:
        return {
            "as_of": None,
            "current_bp": None,
            "change_30d_bp": None,
            "change_90d_bp": None,
            "percentile": None,
        }
    current = points[-1]["v"]
    values = [point["v"] for point in points]
    return {
        "as_of": points[-1]["d"],
        "current_bp": current,
        "change_30d_bp": _calendar_day_change(points, 30),
        "change_90d_bp": _calendar_day_change(points, 90),
        "percentile": (
            _percentile_rank(values, current)
            if len(values) >= CREDIT_MIN_SAMPLE
            else None
        ),
    }


def _credit_payload(
    ig_raw: list[dict[str, Any]], hy_raw: list[dict[str, Any]]
) -> dict[str, Any]:
    ig = _credit_bp_points(ig_raw)
    hy = _credit_bp_points(hy_raw)
    ig_map = {point["d"]: point["v"] for point in ig}
    hy_map = {point["d"]: point["v"] for point in hy}
    dates = sorted(set(ig_map) | set(hy_map))
    common_dates = sorted(set(ig_map) & set(hy_map))
    hy_ig_points = [
        {"d": day, "v": round(hy_map[day] - ig_map[day], 2)}
        for day in common_dates
    ]
    hy_ig_ratio = (
        round(hy_map[common_dates[-1]] / ig_map[common_dates[-1]], 2)
        if common_dates and ig_map[common_dates[-1]] > 0
        else None
    )
    return {
        "unit": "bp",
        "ig": _credit_summary(ig),
        "hy": _credit_summary(hy),
        "hy_ig": _credit_summary(hy_ig_points),
        "hy_ig_ratio": hy_ig_ratio,
        "series": [
            {"d": day, "ig": ig_map.get(day), "hy": hy_map.get(day)}
            for day in dates
        ],
        "hy_ig_series": hy_ig_points,
        "hy_change_30d_series": _calendar_day_change_series(hy, 30),
        "sample": {
            "start": dates[0] if dates else None,
            "end": dates[-1] if dates else None,
            "observations": len(dates),
            "ig_observations": len(ig),
            "hy_observations": len(hy),
        },
        "missing": {
            "ig": None if ig else f"IG OAS（FRED {CREDIT_SERIES['ig']}）暂无可用数据。",
            "hy": None if hy else f"HY OAS（FRED {CREDIT_SERIES['hy']}）暂无可用数据。",
        },
        "note": (
            f"IG 与 HY 分别为 FRED {CREDIT_SERIES['ig']}、{CREDIT_SERIES['hy']}，"
            f"原值乘 100 转为 bp。HY−IG 信用分层与比率按共同交易日计算；分位使用各自完整可用样本的弱小于等于占比，"
            f"少于 {CREDIT_MIN_SAMPLE} 个观测时不返回；30/90 日变化按自然日回溯，"
            f"采用目标日或之前最近且间隔不超过 {CREDIT_MAX_BASELINE_GAP_DAYS} 天的观测。"
            "series 为两条序列按日期外连接的结果。"
        ),
    }


def _share(values: list[float]) -> float | None:
    clean = [value for value in values if value is not None]
    return round(sum(clean) / len(clean) * 100, 1) if clean else None


def _sector(item: dict[str, Any]) -> str:
    raw = str(item.get("sector") or "").strip()
    if raw:
        if raw in SECTOR_MAP:
            return SECTOR_MAP[raw]
        for label, keywords in SECTOR_RULES:
            if any(keyword in raw.lower() for keyword in keywords):
                return label
    industry = str(item.get("industry") or "").strip()
    if industry in SECTOR_MAP:
        return SECTOR_MAP[industry]
    text = f"{industry} {raw}".lower()
    for label, keywords in SECTOR_RULES:
        if any(keyword in text for keyword in keywords):
            return label
    return "其他"


def _ma_deviation(closes: list[float], window: int = 200) -> float | None:
    values = [value for value in closes if value is not None and value > 0]
    if len(values) <= window:
        return None
    average = sum(values[-window:]) / window
    if average <= 0:
        return None
    return round((values[-1] / average - 1) * 100, 2)


async def _historical(symbol: str, days: int) -> list[dict[str, Any]]:
    try:
        result = await hub.daily_history(symbol, days, ttl=1800)
        return result.get("bars") or []
    except Exception:
        return []


def _bar_map(bars: list[dict[str, Any]]) -> dict[str, float]:
    result = {}
    for bar in bars:
        if bar.get("c") is None:
            continue
        try:
            result[str(bar["t"])[:10]] = float(bar["c"])
        except (KeyError, TypeError, ValueError):
            continue
    return result


def _ratio_from_bars(
    left_bars: list[dict[str, Any]], right_bars: list[dict[str, Any]], limit: int = 60
) -> list[dict[str, Any]]:
    left = _bar_map(left_bars)
    right = _bar_map(right_bars)
    dates = sorted(set(left) & set(right))
    points = [
        {"d": day, "v": round(left[day] / right[day], 4)}
        for day in dates
        if right[day] > 0
    ]
    return points[-limit:]


def _raw_payload(
    labels: dict[str, str],
    histories: dict[str, list[dict[str, Any]]],
    *,
    calendar_symbol: str = "SPY",
    limit: int = 260,
) -> dict[str, Any]:
    calendar = _bar_map(histories.get(calendar_symbol, []))
    if not calendar:
        for bars in histories.values():
            calendar = _bar_map(bars)
            if calendar:
                break
    if not calendar:
        return {"dates": [], "series": []}
    dates = sorted(calendar)[-limit:]

    series = []
    for symbol, label in labels.items():
        closes = _bar_map(histories.get(symbol, []))
        if not closes:
            continue
        series.append(
            {
                "symbol": symbol,
                "name": label,
                "values": [closes.get(day) for day in dates],
            }
        )
    return {"dates": dates, "series": series}


def _raw_from_maps(
    labels: dict[str, str],
    maps: dict[str, dict[str, float]],
    *,
    limit: int = 260,
) -> dict[str, Any]:
    all_dates = sorted(set().union(*(set(closes) for closes in maps.values() if closes)))
    dates = all_dates[-limit:]
    if not dates:
        return {"dates": [], "series": []}
    series = [
        {
            "symbol": symbol,
            "name": label,
            "values": [maps.get(symbol, {}).get(day) for day in dates],
        }
        for symbol, label in labels.items()
        if maps.get(symbol)
    ]
    return {"dates": dates, "series": series}


def _ytd_change(bars: list[dict[str, Any]]) -> float | None:
    closes = _bar_map(bars)
    if not closes:
        return None
    year_start = f"{datetime.now(ET).year}-01-01"
    dates = [day for day in sorted(closes) if day >= year_start]
    if not dates:
        return None
    base = closes[dates[0]]
    if not base:
        return None
    return round((closes[dates[-1]] / base - 1) * 100, 2)


def _spread_series(
    left_points: list[dict[str, Any]], right_points: list[dict[str, Any]], limit: int = 250
) -> list[dict[str, Any]]:
    left = {point["d"]: float(point["v"]) for point in left_points if point.get("v") is not None}
    right = {point["d"]: float(point["v"]) for point in right_points if point.get("v") is not None}
    dates = sorted(set(left) & set(right))
    return [{"d": day, "v": round(left[day] - right[day], 2)} for day in dates][-limit:]


def _breadth_trend(
    histories: dict[str, list[dict[str, Any]]],
    *,
    short: int = 50,
    long: int = 200,
    limit: int = 200,
) -> dict[str, Any]:
    maps = {symbol: _bar_map(bars) for symbol, bars in histories.items()}
    maps = {symbol: closes for symbol, closes in maps.items() if closes}
    if len(maps) < 6:
        return {"dates": [], "series": [], "sample": len(maps)}
    dates = sorted({day for closes in maps.values() for day in closes})
    min_quorum = max(6, int(round(len(maps) * 0.6)))

    short_ma: dict[str, dict[str, float]] = {}
    long_ma: dict[str, dict[str, float]] = {}
    for symbol, closes in maps.items():
        symbol_dates = sorted(closes)
        values = [closes[day] for day in symbol_dates]
        total = 0.0
        short_values: dict[str, float] = {}
        for index, value in enumerate(values):
            total += value
            if index >= short:
                total -= values[index - short]
            if index >= short - 1:
                short_values[symbol_dates[index]] = total / short
        short_ma[symbol] = short_values

        total = 0.0
        long_values: dict[str, float] = {}
        for index, value in enumerate(values):
            total += value
            if index >= long:
                total -= values[index - long]
            if index >= long - 1:
                long_values[symbol_dates[index]] = total / long
        long_ma[symbol] = long_values

    above_short: list[float] = []
    above_long: list[float | None] = []
    advancing: list[float | None] = []
    short_samples: list[int] = []
    long_samples: list[int] = []
    advancing_samples: list[int] = []
    sample_dates: list[str] = []
    for index, day in enumerate(dates):
        short_hits = 0
        short_count = 0
        long_hits = 0
        long_count = 0
        advancers = 0
        adv_count = 0
        for symbol, closes in maps.items():
            price = closes.get(day)
            if price is None:
                continue
            short_value = short_ma[symbol].get(day)
            if short_value is not None:
                short_count += 1
                if price > short_value:
                    short_hits += 1
            long_value = long_ma[symbol].get(day)
            if long_value is not None:
                long_count += 1
                if price > long_value:
                    long_hits += 1
            previous = closes.get(dates[index - 1]) if index > 0 else None
            if previous is not None:
                adv_count += 1
                if price > previous:
                    advancers += 1
        if short_count < min_quorum:
            continue
        sample_dates.append(day)
        above_short.append(round(short_hits / short_count * 100, 1))
        above_long.append(round(long_hits / long_count * 100, 1) if long_count >= min_quorum else None)
        advancing.append(round(advancers / adv_count * 100, 1) if adv_count >= min_quorum else None)
        short_samples.append(short_count)
        long_samples.append(long_count)
        advancing_samples.append(adv_count)

    smoothed_adv: list[float | None] = []
    for index, _ in enumerate(advancing):
        window = [
            value
            for value in advancing[max(0, index - 4) : index + 1]
            if value is not None
        ]
        smoothed_adv.append(round(sum(window) / len(window), 1) if window else None)

    return {
        "dates": sample_dates[-limit:],
        "series": [
            {
                "name": "站上 50 日均线",
                "values": above_short[-limit:],
                "sample_counts": short_samples[-limit:],
            },
            {
                "name": "站上 200 日均线",
                "values": above_long[-limit:],
                "sample_counts": long_samples[-limit:],
            },
            {
                "name": "上涨家数占比（5 日）",
                "values": smoothed_adv[-limit:],
                "sample_counts": advancing_samples[-limit:],
            },
        ],
        "sample": len(maps),
    }


def _correlation_series(
    histories: dict[str, list[dict[str, Any]]],
    *,
    window: int = 21,
    limit: int = 160,
) -> dict[str, Any]:
    maps = {symbol: _bar_map(bars) for symbol, bars in histories.items()}
    maps = {symbol: closes for symbol, closes in maps.items() if closes}
    if len(maps) < 6:
        return {"available": False, "sample": len(maps), "series": []}
    dates = sorted(set.intersection(*(set(closes) for closes in maps.values())))
    if len(dates) < window + 10:
        return {"available": False, "sample": len(maps), "series": []}
    matrix = np.array(
        [[maps[symbol][day] for day in dates] for symbol in maps], dtype=float
    )
    returns = matrix[:, 1:] / matrix[:, :-1] - 1
    returns = np.nan_to_num(returns, nan=0.0)
    sample = len(maps)
    upper_idx = np.triu_indices(sample, k=1)
    values = []
    for end in range(window, returns.shape[1] + 1):
        block = returns[:, end - window : end]
        if block.shape[1] < window:
            continue
        with np.errstate(divide="ignore", invalid="ignore"):
            corr = np.corrcoef(block)
        off_diag = corr[upper_idx]
        valid = off_diag[np.isfinite(off_diag)]
        if valid.size == 0:
            continue
        values.append(round(float(valid.mean()), 4))
    if not values:
        return {"available": False, "sample": sample, "series": []}
    data = [
        {"d": dates[window + index], "v": values[index]}
        for index in range(len(values))
    ][-limit:]
    current = data[-1]["v"] if data else None
    ordered = sorted(value for value in values)
    percentile = (
        round(sum(1 for value in ordered if value <= current) / len(ordered) * 100, 1)
        if current is not None
        else None
    )
    return {
        "available": True,
        "sample": sample,
        "window": window,
        "current": current,
        "percentile": percentile,
        "median": round(statistics.median(values), 4),
        "min": round(min(values), 4),
        "max": round(max(values), 4),
        "series": data,
    }


async def _fred_points(series_id: str, years: int) -> list[dict[str, Any]]:
    try:
        return await fred.series_external(series_id, years)
    except Exception:
        return []


async def _cboe_points(series: str, days: int) -> list[dict[str, Any]]:
    try:
        bars = await cboe.history(series, days + 1)
        return [
            {"d": str(bar["t"])[:10], "v": float(bar["c"])}
            for bar in bars
            if bar.get("c") is not None
        ]
    except Exception:
        return []


async def _build() -> dict[str, Any]:
    snapshot = await eastmoney.screener_universe(14000)
    items = snapshot.get("items") or []
    stocks = [
        item
        for item in items
        if not item.get("is_etf")
        and item.get("price")
        and item.get("market_cap")
        and item["market_cap"] > 0
    ]
    total_cap = sum(item["market_cap"] for item in stocks) or 1.0

    for item in stocks:
        item["_sector"] = _sector(item)
        item["_weight"] = item["market_cap"] / total_cap
        low = item.get("week52_low")
        high = item.get("week52_high")
        item["_off_low"] = (
            round((item["price"] / low - 1) * 100, 2)
            if low and low > 0
            else None
        )
        item["_off_high"] = (
            round((high - item["price"]) / high * 100, 2)
            if high and high > 0
            else None
        )

    # 市场宽度：使用市值不低于 1 亿美元的普通股，避免微盘噪声。
    liquid = [item for item in stocks if item["market_cap"] >= 1e8]
    changes = [
        float(item["change_pct"])
        for item in liquid
        if item.get("change_pct") is not None and abs(float(item["change_pct"])) <= 40
    ]
    advancers = sum(1 for value in changes if value > 0.05)
    decliners = sum(1 for value in changes if value < -0.05)
    flat = len(changes) - advancers - decliners
    off_high = [item["_off_high"] for item in liquid if item["_off_high"] is not None]
    off_low = [item["_off_low"] for item in liquid if item["_off_low"] is not None]
    chg60 = [
        float(item["chg_60d"])
        for item in liquid
        if item.get("chg_60d") is not None and math.isfinite(float(item["chg_60d"]))
    ]
    new_highs = sum(
        1
        for item in liquid
        if item.get("week52_high")
        and item["price"] >= float(item["week52_high"]) * 0.995
    )
    new_lows = sum(
        1
        for item in liquid
        if item.get("week52_low")
        and item["price"] <= float(item["week52_low"]) * 1.005
    )
    breadth = {
        "sample": len(liquid),
        "change_sample": len(changes),
        "chg_60d_sample": len(chg60),
        "off_high_sample": len(off_high),
        "off_low_sample": len(off_low),
        "advancers": advancers,
        "decliners": decliners,
        "unchanged": flat,
        "up_ratio": round(advancers / len(changes) * 100, 1) if changes else None,
        "ad_ratio": round(advancers / decliners, 2) if decliners > 0 else None,
        "median_change": _median(changes),
        "median_chg_60d": _median(chg60),
        "within_5pct_high": _share([1.0 if value <= 5 else 0.0 for value in off_high]),
        "within_10pct_low": _share([1.0 if value <= 10 else 0.0 for value in off_low]),
        "rebound_over_30": _share([1.0 if value >= 30 else 0.0 for value in off_low]),
        "new_highs": new_highs,
        "new_lows": new_lows,
        "nh_nl_diff": new_highs - new_lows,
        "nh_nl_pct": round(new_highs / (new_highs + new_lows) * 100, 1) if (new_highs + new_lows) > 0 else None,
    }

    # 头部集中度与科技/防御权重（含赫芬达尔指数 HHI 与等效持股数 Effective N）。
    top = sorted(stocks, key=lambda item: item["market_cap"], reverse=True)[:10]
    top_weight = sum(item["_weight"] for item in top)
    hhi_sum = sum(item["_weight"] ** 2 for item in stocks)
    tech_weight = sum(item["_weight"] for item in stocks if item["_sector"] == "信息技术")
    defensive_weight = sum(
        item["_weight"] for item in stocks if item["_sector"] in DEFENSIVE_SECTORS
    )
    concentration = {
        "top10_weight": round(top_weight * 100, 1),
        "hhi": round(hhi_sum * 10000, 1) if stocks else None,
        "effective_n": round(1 / hhi_sum, 1) if hhi_sum > 0 else None,
        "top10": [
            {
                "symbol": item["symbol"],
                "name": item.get("name"),
                "weight": round(item["_weight"] * 100, 2),
                "market_cap": item["market_cap"],
                "chg_ytd": item.get("chg_ytd"),
            }
            for item in top
        ],
        "tech_weight": round(tech_weight * 100, 1),
        "defensive_weight": round(defensive_weight * 100, 1),
        "other_weight": round(max(0.0, 1 - tech_weight - defensive_weight) * 100, 1),
    }

    # 板块轮动：按中位数 60 日涨跌排序。
    sectors: dict[str, list[dict[str, Any]]] = {}
    for item in stocks:
        sectors.setdefault(item["_sector"], []).append(item)
    sector_rows = []
    for name, group in sectors.items():
        if not group:
            continue
        sector_rows.append(
            {
                "name": name,
                "count": len(group),
                "weight": round(sum(item["_weight"] for item in group) * 100, 1),
                "chg_60d": _median(
                    [float(item["chg_60d"]) for item in group if item.get("chg_60d") is not None]
                ),
                "chg_ytd": _median(
                    [float(item["chg_ytd"]) for item in group if item.get("chg_ytd") is not None]
                ),
                "rebound": _median(
                    [item["_off_low"] for item in group if item["_off_low"] is not None]
                ),
            }
        )
    sector_rows.sort(key=lambda item: item["chg_60d"] if item["chg_60d"] is not None else -999, reverse=True)

    # 52 周低点反弹榜（市值不低于 100 亿美元，过滤极端小盘反弹）。
    rebound = [
        item
        for item in stocks
        if item["market_cap"] >= 1e10
        and item["_off_low"] is not None
        and 0 < item["_off_low"] < 200
    ]
    rebound.sort(key=lambda item: item["_off_low"], reverse=True)
    rebound_rows = [
        {
            "symbol": item["symbol"],
            "name": item.get("name"),
            "sector": item["_sector"],
            "price": item["price"],
            "rebound": item["_off_low"],
            "off_high": item["_off_high"],
            "chg_ytd": item.get("chg_ytd"),
            "pe": item.get("pe"),
            "market_cap": item["market_cap"],
        }
        for item in rebound[:20]
    ]

    # 估值温度：等权中位数 vs 市值加权，以及科技/半导体/七巨头。
    pe_items = [
        item
        for item in stocks
        if item.get("pe") is not None
        and 0 < float(item["pe"]) < 200
        and item["market_cap"] >= 1e8
    ]
    equal_weight_pe = _median([float(item["pe"]) for item in pe_items])
    cap_weighted_pe = None
    pe_cap = sum(item["market_cap"] for item in pe_items)
    if pe_items:
        earnings = sum(item["market_cap"] / float(item["pe"]) for item in pe_items)
        cap_weighted_pe = round(pe_cap / earnings, 1) if earnings > 0 else None
    tech_pe = _median(
        [float(item["pe"]) for item in pe_items if item["_sector"] == "信息技术"]
    )
    semis_pe = _median(
        [
            float(item["pe"])
            for item in pe_items
            if "semiconductor" in str(item.get("industry", "")).lower()
        ]
    )
    mag7_pe = _median(
        [
            float(item["pe"])
            for item in pe_items
            if item["symbol"] in MAG7
        ]
    )
    top10_pe = _median([float(item["pe"]) for item in top if item.get("pe") is not None])
    valuation = {
        "equal_weight_pe": equal_weight_pe,
        "cap_weighted_pe": cap_weighted_pe,
        "tech_pe": tech_pe,
        "semis_pe": semis_pe,
        "mag7_pe": mag7_pe,
        "top10_pe": top10_pe,
        "pe_sample": len(pe_items),
        "positive_pe_sample": len(pe_items),
        "cap_weighted_pe_coverage": round(pe_cap / total_cap * 100, 1) if stocks else None,
        "note": "市值加权 PE 仅使用 0 < PE < 200 且市值不低于 1 亿美元的有效正盈利样本；市值覆盖率为这些样本市值占全部股票样本市值的比例。",
        "groups": [
            {"name": "全市场等权", "pe": equal_weight_pe},
            {"name": "全市场市值加权", "pe": cap_weighted_pe},
            {"name": "前十大", "pe": top10_pe},
            {"name": "信息技术", "pe": tech_pe},
            {"name": "半导体", "pe": semis_pe},
            {"name": "七巨头", "pe": mag7_pe},
        ],
    }

    # 风格因子、能源相对表现与黄金专题所需的历史行情。
    history_symbols = (
        "SPY",
        "IWM",
        "GLD",
        "CPER",
        "TLT",
        "NOBL",
        "MTUM",
        "RSP",
        "XLE",
        "GDX",
        "COPX",
        "XME",
    )
    results = await asyncio.gather(
        tencent.batch_quotes(list(FACTOR_ETFS)),
        tencent.batch_quotes(list(MINER_ETFS)),
        _cboe_points("VIX", 260),
        _fred_points("DCOILBRENTEU", 3),
        _fred_points("DFII10", 2),
        _fred_points("DCOILWTICO", 3),
        _fred_points(CREDIT_SERIES["ig"], 3),
        _fred_points(CREDIT_SERIES["hy"], 3),
        *(_historical(symbol, 520) for symbol in history_symbols),
    )
    (
        factor_quotes,
        miner_quotes,
        vix_points,
        brent_points,
        real_yield_points,
        wti_points,
        ig_points,
        hy_points,
    ) = results[:8]
    if not vix_points:
        vix_points = await _fred_points("VIXCLS", 1)
    try:
        vix_live = await yahoo.index_quote("^VIX")
    except Exception:
        vix_live = None
    if vix_live and vix_live.get("date") and vix_live.get("value") is not None:
        merged = list(vix_points or [])
        if merged and merged[-1]["d"] < vix_live["date"]:
            merged.append({"d": vix_live["date"], "v": vix_live["value"]})
        elif merged and merged[-1]["d"] == vix_live["date"]:
            merged[-1] = {"d": vix_live["date"], "v": vix_live["value"]}
        elif not merged:
            merged = [{"d": vix_live["date"], "v": vix_live["value"]}]
        vix_points = merged
    histories = dict(zip(history_symbols, results[8:]))

    factor_by_symbol = {item["symbol"]: item for item in factor_quotes}
    factor_rows = [
        {
            "symbol": symbol,
            "name": label,
            "chg_60d": factor_by_symbol.get(symbol, {}).get("chg_60d"),
            "chg_ytd": factor_by_symbol.get(symbol, {}).get("chg_ytd"),
            "price": factor_by_symbol.get(symbol, {}).get("price"),
        }
        for symbol, label in FACTOR_ETFS.items()
        if symbol in factor_by_symbol
    ]
    miner_by_symbol = {item["symbol"]: item for item in miner_quotes}
    miner_rows = [
        {
            "symbol": symbol,
            "name": label,
            "chg_60d": miner_by_symbol.get(symbol, {}).get("chg_60d"),
            "chg_ytd": miner_by_symbol.get(symbol, {}).get("chg_ytd"),
        }
        for symbol, label in MINER_ETFS.items()
        if symbol in miner_by_symbol
    ]

    style_relative = _raw_payload(FACTOR_ETFS, histories, calendar_symbol="SPY")
    energy_relative = _raw_payload(ENERGY_ETFS, histories, calendar_symbol="XLE")
    gold_relative = _raw_payload(GOLD_BASKET, histories, calendar_symbol="GLD")
    ratio_points = _ratio_from_bars(histories["SPY"], histories["IWM"], 260)
    spy_rsp_ratio = _ratio_from_bars(histories["SPY"], histories["RSP"], 260)
    gold_tlt_points = _ratio_from_bars(histories["GLD"], histories["TLT"], 320)
    gold_miners_ratio = _ratio_from_bars(histories["GDX"], histories["GLD"], 260)
    copper_miners_ratio = _ratio_from_bars(histories["COPX"], histories["CPER"], 260)
    gold_copper_ratio = _ratio_from_bars(histories["GLD"], histories["CPER"], 260)

    def _change_60d(symbol: str) -> float | None:
        closes = [float(bar["c"]) for bar in histories.get(symbol, []) if bar.get("c")]
        if len(closes) > 60 and closes[-61] > 0:
            return round((closes[-1] / closes[-61] - 1) * 100, 2)
        return None

    energy_rows = [
        {
            "symbol": symbol,
            "name": label,
            "chg_ytd": _ytd_change(histories.get(symbol, [])),
            "chg_60d": _change_60d(symbol),
            "price": next(
                (
                    float(bar["c"])
                    for bar in reversed(histories.get(symbol, []))
                    if bar.get("c")
                ),
                None,
            ),
        }
        for symbol, label in ENERGY_ETFS.items()
    ]

    # 波动与离散度。
    vix_latest = vix_points[-1] if vix_points else None
    vix_change_1m = (
        round(vix_latest["v"] - vix_points[-22]["v"], 2)
        if vix_latest and len(vix_points) > 21
        else None
    )
    dispersion_values = [
        float(item["chg_60d"])
        for item in liquid
        if item.get("chg_60d") is not None and math.isfinite(float(item["chg_60d"]))
    ]
    p25_60d = round(statistics.quantiles(dispersion_values, n=4)[0], 2) if len(dispersion_values) > 3 else None
    p75_60d = round(statistics.quantiles(dispersion_values, n=4)[2], 2) if len(dispersion_values) > 3 else None
    dispersion = {
        "std_60d": round(statistics.stdev(dispersion_values), 2) if len(dispersion_values) > 1 else None,
        "p25_60d": p25_60d,
        "p75_60d": p75_60d,
        "iqr_60d": round(p75_60d - p25_60d, 2) if p25_60d is not None and p75_60d is not None else None,
        "sample": len(dispersion_values),
    }
    volatility = {
        "vix": vix_latest["v"] if vix_latest else None,
        "vix_change_1m": vix_change_1m,
        "vix_percentile": (
            round(sum(1 for point in vix_points if point["v"] <= vix_latest["v"]) / len(vix_points) * 100, 1)
            if vix_points and vix_latest
            else None
        ),
        "vix_series": [
            {"d": point["d"], "v": float(point["v"])}
            for point in vix_points
            if point.get("v") is not None
        ][-260:],
        "as_of": vix_latest["d"] if vix_latest else None,
        "live": bool(
            vix_live
            and vix_latest
            and vix_live.get("date") == vix_latest["d"]
            and vix_live.get("value") is not None
        ),
        "as_of_label": vix_live.get("as_of_label")
        if vix_live and vix_latest and vix_live.get("date") == vix_latest["d"]
        else (vix_latest["d"] if vix_latest else None),
        "dispersion": dispersion,
    }

    # 商品与矿业：Brent 来自 FRED，黄金/铜使用 ETF 作为代理。
    brent_latest = brent_points[-1] if brent_points else None
    gld_closes = [float(bar["c"]) for bar in histories["GLD"] if bar.get("c")]
    cper_closes = [float(bar["c"]) for bar in histories["CPER"] if bar.get("c")]
    gld_latest = gld_closes[-1] if gld_closes else None
    cper_latest = cper_closes[-1] if cper_closes else None
    commodity_maps = {
        "Brent": {
            point["d"]: float(point["v"])
            for point in brent_points
            if point.get("v") is not None
        },
        "GLD": _bar_map(histories["GLD"]),
        "CPER": _bar_map(histories["CPER"]),
    }
    commodity_relative = _raw_from_maps(
        {"Brent": "布伦特原油", "GLD": "黄金 GLD", "CPER": "铜 CPER"}, commodity_maps
    )
    wti_latest = wti_points[-1] if wti_points else None
    brent_wti_series = _spread_series(brent_points, wti_points, 250)
    commodities = {
        "brent": {
            "value": brent_latest["v"] if brent_latest else None,
            "ma200_dev": _ma_deviation([float(point["v"]) for point in brent_points]),
            "as_of": brent_latest["d"] if brent_latest else None,
            "series": [
                {"d": point["d"], "v": float(point["v"])}
                for point in brent_points
                if point.get("v") is not None
            ][-465:],
        },
        "gold": {
            "value": gld_latest,
            "ma200_dev": _ma_deviation(gld_closes),
            "as_of": str(histories["GLD"][-1]["t"])[:10] if histories["GLD"] else None,
            "series": [
                {"d": str(bar["t"])[:10], "v": float(bar["c"])}
                for bar in histories["GLD"]
                if bar.get("c")
            ][-465:],
        },
        "wti": {
            "value": wti_latest["v"] if wti_latest else None,
            "ma200_dev": _ma_deviation([float(point["v"]) for point in wti_points]),
            "as_of": wti_latest["d"] if wti_latest else None,
            "series": [
                {"d": point["d"], "v": float(point["v"])}
                for point in wti_points
                if point.get("v") is not None
            ][-465:],
        },
        "brent_wti": {
            "value": brent_wti_series[-1]["v"] if brent_wti_series else None,
            "series": brent_wti_series,
        },
        "copper": {
            "value": cper_latest,
            "ma200_dev": _ma_deviation(cper_closes),
            "as_of": str(histories["CPER"][-1]["t"])[:10] if histories["CPER"] else None,
            "series": [
                {"d": str(bar["t"])[:10], "v": float(bar["c"])}
                for bar in histories["CPER"]
                if bar.get("c")
            ][-250:],
        },
        "relative": commodity_relative,
        "copper_miners_ratio": {
            "symbol": "COPX / CPER",
            "value": copper_miners_ratio[-1]["v"] if copper_miners_ratio else None,
            "series": copper_miners_ratio,
        },
        "gold_copper_ratio": {
            "symbol": "GLD / CPER",
            "value": gold_copper_ratio[-1]["v"] if gold_copper_ratio else None,
            "series": gold_copper_ratio,
        },
        "miners": miner_rows,
        "note": "Brent 为 FRED 现货价；黄金与铜分别使用 GLD、CPER ETF 作为代理，COPX/CPER 与 GLD/CPER 均为共同交易日收盘价之比。",
    }

    # 黄金专题：金价、金/债比价、实际利率与矿业股。
    real_latest = real_yield_points[-1] if real_yield_points else None
    earnings_yield = round(100 / cap_weighted_pe, 2) if cap_weighted_pe and cap_weighted_pe > 0 else None
    valuation["earnings_yield"] = earnings_yield
    valuation["real_yield_10y"] = real_latest["v"] if real_latest else None
    valuation["ey_minus_real10"] = (
        round(earnings_yield - real_latest["v"], 2)
        if earnings_yield is not None and real_latest is not None
        else None
    )
    valuation["note"] = (
        "市值加权 PE 仅使用 0 < PE < 200 且市值不低于 1 亿美元的有效正盈利样本；"
        "盈利收益率 E/P = 100/市值加权PE，其减 10Y TIPS 实际收益率（DFII10）仅为事后正盈利代理利差，并非前瞻 ERP。"
    )
    real_change_1m = (
        round(real_latest["v"] - real_yield_points[-22]["v"], 2)
        if real_latest and len(real_yield_points) > 21
        else None
    )
    gld_map = _bar_map(histories["GLD"])
    real_map = {point["d"]: float(point["v"]) for point in real_yield_points}
    common = sorted(set(gld_map) & set(real_map))[-90:]
    gold_real_corr = None
    if len(common) > 10:
        gold_changes = [
            gld_map[common[index]] / gld_map[common[index - 1]] - 1
            for index in range(1, len(common))
        ]
        yield_changes = [
            real_map[common[index]] - real_map[common[index - 1]]
            for index in range(1, len(common))
        ]
        try:
            gold_real_corr = round(statistics.correlation(gold_changes, yield_changes), 3)
        except statistics.StatisticsError:
            gold_real_corr = None
    gold = {
        "price": gld_latest,
        "ytd": _ytd_change(histories["GLD"]),
        "tlt_ytd": _ytd_change(histories["TLT"]),
        "ma200_dev": _ma_deviation(gld_closes),
        "tlt_ratio": {
            "value": gold_tlt_points[-1]["v"] if gold_tlt_points else None,
            "series": gold_tlt_points,
        },
        "miners_ratio": {
            "symbol": "GDX / GLD",
            "value": gold_miners_ratio[-1]["v"] if gold_miners_ratio else None,
            "series": gold_miners_ratio,
        },
        "relative": gold_relative,
        "real_yield": {
            "value": real_latest["v"] if real_latest else None,
            "change_1m": real_change_1m,
            "corr_90d": gold_real_corr,
            "as_of": real_latest["d"] if real_latest else None,
        },
        "miners": miner_rows,
        "note": "黄金使用 GLD ETF 代理，美债使用 TLT ETF 代理；GDX/GLD 为共同交易日收盘价之比；实际利率为 FRED DFII10（10 年期 TIPS 收益率）。",
    }

    credit = _credit_payload(ig_points, hy_points)

    return {
        "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        "universe": {
            "sample": len(stocks),
            "source": snapshot.get("source"),
            "enriched_count": snapshot.get("enriched_count"),
        },
        "breadth": breadth,
        "concentration": concentration,
        "sectors": sector_rows,
        "rebound": rebound_rows,
        "valuation": valuation,
        "style": {
            "factors": factor_rows,
            "relative": style_relative,
            "spy_iwm_ratio": ratio_points,
            "spy_rsp_ratio": spy_rsp_ratio,
            "note": "风格因子相对表现以所选区间首个交易日为 0%；SPY/IWM 与 SPY/RSP 为共同交易日收盘价之比。",
        },
        "energy": {
            "relative": energy_relative,
            "etfs": energy_rows,
            "sector": next((row for row in sector_rows if row["name"] == "能源"), None),
            "note": "能源与矿业 ETF 相对表现以所选区间首个交易日为 0%，口径与上图一致。",
        },
        "gold": gold,
        "credit": credit,
        "volatility": volatility,
        "commodities": commodities,
    }


@router.get("/overview")
async def overview() -> dict[str, Any]:
    return await cache.get_swr(
        "signals:overview:v9",
        live_ttl(60, 900),
        _build,
        persist=True,
        max_stale=3600,
    )


async def _risk_histories_build() -> dict[str, Any]:
    snapshot = await eastmoney.screener_universe(14000)
    stocks = [
        item
        for item in snapshot.get("items") or []
        if not item.get("is_etf") and item.get("market_cap") and item.get("symbol")
    ]
    stocks.sort(key=lambda item: item["market_cap"], reverse=True)
    symbols = [item["symbol"] for item in stocks[:50]]
    semaphore = asyncio.Semaphore(8)

    async def one(symbol: str) -> tuple[str, list[dict[str, Any]]]:
        async with semaphore:
            return symbol, await _historical(symbol, 330)

    histories = dict(await asyncio.gather(*(one(symbol) for symbol in symbols)))
    histories = {symbol: bars for symbol, bars in histories.items() if len(bars) >= 150}
    return {
        "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        "histories": histories,
        "universe_source": snapshot.get("source"),
    }


async def _risk_histories() -> dict[str, Any]:
    return await cache.get_swr(
        "signals:risk-histories:v2",
        live_ttl(300, 6 * 3600),
        _risk_histories_build,
        persist=True,
        max_stale=12 * 3600,
    )


async def _breadth_build() -> dict[str, Any]:
    payload = await _risk_histories()
    trend = _breadth_trend(payload.get("histories") or {})
    sample = trend.get("sample", 0)
    return {
        "available": bool(trend.get("dates") and trend.get("series")),
        "as_of": payload.get("as_of"),
        "breadth_trend": trend,
        "sample": sample,
        "window": 200,
        "note": f"以当前市值前 50 只大市值股票近似标普 500 成分股，实际有效样本 {sample} 只；宽度走势使用同一组股票的 50/200 日均线与上涨家数占比，各序列 sample_counts 与日期对齐。当前成分快照存在幸存者偏差，不包含历史退市或被调出的股票。",
    }


@router.get("/breadth")
async def breadth() -> dict[str, Any]:
    return await cache.get_swr(
        "signals:breadth:v3",
        live_ttl(180, 6 * 3600),
        _breadth_build,
        persist=True,
        max_stale=12 * 3600,
    )


async def _correlation_build() -> dict[str, Any]:
    payload = await _risk_histories()
    result = _correlation_series(payload.get("histories") or {}, window=21, limit=200)
    return {
        "as_of": payload.get("as_of"),
        "available": result.get("available", False),
        "sample": result.get("sample", 0),
        "window": result.get("window", 21),
        "current": result.get("current"),
        "percentile": result.get("percentile"),
        "median": result.get("median"),
        "min": result.get("min"),
        "max": result.get("max"),
        "series": result.get("series", []),
        "universe_source": payload.get("universe_source"),
        "note": f"以当前市值前 50 只大市值股票近似标普 500 成分股，实际有效样本 {result.get('sample', 0)} 只，使用 21 个交易日窗口计算滚动平均两两相关性。当前成分快照存在幸存者偏差，不包含历史退市或被调出的股票。",
    }


@router.get("/correlation")
async def correlation() -> dict[str, Any]:
    return await cache.get_swr(
        "signals:correlation:v4",
        live_ttl(300, 6 * 3600),
        _correlation_build,
        persist=True,
        max_stale=12 * 3600,
    )


def _group_payload(
    items: list[dict[str, Any]], fcf_map: dict[str, dict[str, Any] | None], sample: list[str]
) -> dict[str, Any]:
    pe_items = [
        item
        for item in items
        if item.get("pe") is not None and 0 < float(item["pe"]) < 200
    ]
    median_pe = _median([float(item["pe"]) for item in pe_items])
    cap_pe = None
    if pe_items:
        earnings = sum(item["market_cap"] / float(item["pe"]) for item in pe_items)
        cap_pe = round(sum(item["market_cap"] for item in pe_items) / earnings, 1) if earnings > 0 else None
    sample_items = [item for item in items if item.get("symbol") in sample]
    fcf_rows = [
        {
            "symbol": item["symbol"],
            "fcf": fcf_map[item["symbol"]].get("fcf"),
            "market_cap": item["market_cap"],
        }
        for item in sample_items
        if fcf_map.get(item["symbol"]) and fcf_map[item["symbol"]].get("fcf") is not None
    ]
    fcf_total = sum(row["fcf"] for row in fcf_rows)
    sample_cap = sum(row["market_cap"] for row in fcf_rows)
    fcf_yield = round(fcf_total / sample_cap * 100, 2) if sample_cap and fcf_rows else None
    median_yield = _median(
        [
            row["fcf"] / row["market_cap"] * 100
            for row in fcf_rows
            if row["market_cap"] and row["fcf"] is not None
        ]
    )
    return {
        "count": len(items),
        "median_pe": median_pe,
        "cap_weighted_pe": cap_pe,
        "market_cap": sum(item["market_cap"] for item in items),
        "fcf_sample": len(fcf_rows),
        "fcf_yield": fcf_yield,
        "median_fcf_yield": median_yield,
        "fcf_total": fcf_total if fcf_rows else None,
    }


async def _cashflow_build() -> dict[str, Any]:
    snapshot = await eastmoney.screener_universe(14000)
    stocks = [
        item
        for item in snapshot.get("items") or []
        if not item.get("is_etf") and item.get("market_cap") and item.get("symbol")
    ]
    stocks.sort(key=lambda item: item["market_cap"], reverse=True)
    by_symbol = {item["symbol"]: item for item in stocks}
    sp_items = stocks[:500]

    ndx_symbols = await nasdaq.nasdaq100_symbols()
    ndx_items = [by_symbol[symbol] for symbol in ndx_symbols if symbol in by_symbol]
    if not ndx_items:
        ndx_items = [
            item for item in stocks if _sector(item) == "信息技术"
        ][:100]

    def sample_symbols(items: list[dict[str, Any]], limit: int = 12) -> list[str]:
        picked: list[str] = []
        for item in items:
            if _sector(item) == "金融":
                continue
            symbol = item["symbol"]
            if symbol in picked:
                continue
            picked.append(symbol)
            if len(picked) >= limit:
                break
        return picked

    sp_sample = sample_symbols(sp_items)
    ndx_sample = sample_symbols(ndx_items)
    union = list(dict.fromkeys(sp_sample + ndx_sample))
    semaphore = asyncio.Semaphore(6)

    async def one(symbol: str) -> tuple[str, dict[str, Any] | None]:
        async with semaphore:
            try:
                return symbol, await edgar.latest_fcf(symbol)
            except Exception:
                return symbol, None

    fcf_map = dict(await asyncio.gather(*(one(symbol) for symbol in union)))
    return {
        "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        "sp500": _group_payload(sp_items, fcf_map, sp_sample),
        "ndx": _group_payload(ndx_items, fcf_map, ndx_sample),
        "sp_sample": sp_sample,
        "ndx_sample": ndx_sample,
        "note": "标普 500 按市值前 500 近似；纳指 100 使用 Nasdaq 官方成分；FCF 为最近财年、来自 SEC EDGAR，FCF 收益率为头部非金融样本合计 FCF / 样本市值。",
    }


@router.get("/cashflow")
async def cashflow() -> dict[str, Any]:
    return await cache.get_swr(
        "signals:cashflow:v1", 6 * 3600, _cashflow_build, persist=True, max_stale=24 * 3600
    )
