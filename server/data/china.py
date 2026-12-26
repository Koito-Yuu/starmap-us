"""美联储政策利率周期与 A 股主要指数的传导分析。

数据：
- A 股指数日线：东方财富，前复权（指数无需复权，仅取收盘）。
- 政策利率：FRED DFEDTARU / DFEDTARL，取目标区间中点。
"""

from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta
from typing import Any

from server.config import BROWSER_UA, CACHE_DIR
from server.data import fred
from server.data.cache import JsonCache
from server.data.http import UpstreamError, client_for

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
http = client_for("china")
PUSH2HIS = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
TENCENT_KLINE = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
HEADERS = {
    "User-Agent": BROWSER_UA,
    "Referer": "https://quote.eastmoney.com/",
}
START_DATE = "2014-01-01"
HORIZON = 20

INDEXES = (
    {"id": "sh", "code": "000001", "secid": "1.000001", "tencent": "sh000001", "label": "上证指数"},
    {"id": "cyb", "code": "399006", "secid": "0.399006", "tencent": "sz399006", "label": "创业板指"},
    {"id": "kc50", "code": "000688", "secid": "1.000688", "tencent": "sh000688", "label": "科创50"},
)

# FOMC 已公布的目标利率上限路径（2014–2023）；FRED 残段只用于 2024 年后的更新。
FALLBACK_STEPS = (
    ("2014-01-01", 0.25),
    ("2015-12-17", 0.50),
    ("2016-12-15", 0.75),
    ("2017-03-16", 1.00),
    ("2017-06-15", 1.25),
    ("2017-12-14", 1.50),
    ("2018-03-22", 1.75),
    ("2018-06-14", 2.00),
    ("2018-09-27", 2.25),
    ("2018-12-20", 2.50),
    ("2019-08-01", 2.25),
    ("2019-09-19", 2.00),
    ("2019-10-31", 1.75),
    ("2020-03-04", 1.25),
    ("2020-03-16", 0.25),
    ("2022-03-17", 0.50),
    ("2022-05-05", 1.00),
    ("2022-06-16", 1.75),
    ("2022-07-28", 2.50),
    ("2022-09-22", 3.25),
    ("2022-11-03", 4.00),
    ("2022-12-15", 4.50),
    ("2023-02-02", 4.75),
    ("2023-03-23", 5.00),
    ("2023-05-04", 5.25),
    ("2023-07-27", 5.50),
)
STITCH_FROM = "2024-09-18"

CIRCLED = ("①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨")


def _day(value: str) -> date:
    return datetime.strptime(value[:10], "%Y-%m-%d").date()


def _month_label(value: str) -> str:
    return f"{value[2:4]}.{value[5:7]}"


def _closest(points: list[dict[str, Any]], target: str, *, after: bool) -> dict[str, Any] | None:
    """取目标日期当天或之前/之后最近的观测。"""
    if not points:
        return None
    if after:
        for point in points:
            if point["d"] >= target:
                return point
        return None
    found = None
    for point in points:
        if point["d"] <= target:
            found = point
        else:
            break
    return found


async def _tencent_points(code: str, start: str = START_DATE) -> list[dict[str, Any]]:
    """腾讯 K 线单次最多 640 根，按区间向前分页直到覆盖起点。"""
    end = datetime.now().date().isoformat()
    collected: dict[str, float] = {}
    for _ in range(12):
        payload = await http.get_json(
            TENCENT_KLINE,
            params={"param": f"{code},day,{start},{end},640,qfq"},
            headers={**HEADERS, "Referer": "https://gu.qq.com/"},
        )
        node = ((payload or {}).get("data") or {}).get(code) or {}
        rows = node.get("qfqday") or node.get("day") or []
        if not rows:
            break
        for row in rows:
            if len(row) < 3:
                continue
            day = str(row[0])
            try:
                close = float(row[2])
            except (TypeError, ValueError):
                continue
            if close > 0 and day >= start:
                collected[day] = round(close, 2)
        first = str(rows[0][0])
        if first <= start:
            break
        end = (datetime.strptime(first, "%Y-%m-%d") - timedelta(days=1)).date().isoformat()
    if not collected:
        raise UpstreamError("腾讯 K 线返回为空")
    return [{"d": day, "c": value} for day, value in sorted(collected.items())]


async def _eastmoney_points(secid: str, days: int = 4200) -> list[dict[str, Any]]:
    rows: list[Any] = []
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            payload = await http.get_json(
                PUSH2HIS,
                params={
                    "secid": secid,
                    "klt": 101,
                    "fqt": 1,
                    "lmt": max(400, min(int(days), 6000)),
                    "end": "20500101",
                    "fields1": "f1,f2,f3,f4,f5,f6",
                    "fields2": "f51,f52,f53,f54,f55,f56",
                },
                headers=HEADERS,
            )
            rows = ((payload or {}).get("data") or {}).get("klines") or []
            if rows:
                break
        except Exception as exc:
            last_error = exc
        await asyncio.sleep(0.4 * (attempt + 1))
    if not rows:
        raise UpstreamError(f"东财 K 线暂不可用：{type(last_error).__name__ if last_error else 'empty'}")
    points: list[dict[str, Any]] = []
    for row in rows:
        parts = str(row).split(",")
        if len(parts) < 3:
            continue
        try:
            close = float(parts[2])
        except ValueError:
            continue
        if close > 0:
            points.append({"d": parts[0], "c": round(close, 2)})
    return points


async def index_history(index: dict[str, str], days: int = 4200) -> list[dict[str, Any]]:
    async def factory() -> list[dict[str, Any]]:
        errors = []
        for label, loader in (
            ("腾讯", lambda: _tencent_points(index["tencent"])),
            ("东财", lambda: _eastmoney_points(index["secid"], days)),
        ):
            try:
                points = await loader()
                if points:
                    return points
            except Exception as exc:
                errors.append(f"{label}:{type(exc).__name__}")
        raise UpstreamError(f"{index['label']}历史暂不可用（{'/'.join(errors)}）")

    return await cache.get_swr(
        f"china:index:v2:{index['secid']}",
        1800,
        factory,
        persist=True,
        max_stale=7 * 86400,
    )


def _merge_incomplete(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """FRED 只返回近年残段时，用已公布的完整历史路径补齐，再拼接可信的近年变动。"""
    if not steps or steps[0]["d"] <= "2015-06-01":
        return steps
    reliable = [item for item in steps if item["d"] >= STITCH_FROM]
    fallback = [{"d": day, "v": value} for day, value in FALLBACK_STEPS]
    if not reliable:
        return fallback
    if (_day(reliable[0]["d"]) - _day(fallback[-1]["d"])).days > 500:
        return reliable
    return fallback + reliable


def _policy_steps(points: list[dict[str, Any]], start: str = START_DATE) -> list[dict[str, Any]]:
    """把日频目标利率压缩为阶梯变化点，起点取 start 当日或之前的值。"""
    rows = [item for item in points if item.get("v") is not None]
    if not rows:
        return []
    rows.sort(key=lambda item: item["d"])
    steps: list[dict[str, Any]] = []
    before = [item for item in rows if item["d"] <= start]
    if before:
        steps.append({"d": start, "v": round(float(before[-1]["v"]), 3)})
    seen = steps[-1]["v"] if steps else None
    for item in rows:
        if item["d"] <= start:
            continue
        value = round(float(item["v"]), 3)
        if seen is None or abs(value - seen) > 0.001:
            steps.append({"d": item["d"], "v": value})
            seen = value
    return _merge_incomplete(steps)


def _policy_mid(upper: list[dict[str, Any]], lower: list[dict[str, Any]]) -> list[dict[str, Any]]:
    lower_map = {item["d"]: item["v"] for item in lower}
    rows = []
    for item in upper:
        pair = lower_map.get(item["d"])
        if pair is None or item.get("v") is None:
            continue
        rows.append({"d": item["d"], "v": round((float(item["v"]) + float(pair)) / 2, 3)})
    return rows


def _policy_phases(steps: list[dict[str, Any]], last_date: str) -> list[dict[str, Any]]:
    changes = []
    for previous, current in zip(steps, steps[1:]):
        delta = round(current["v"] - previous["v"], 3)
        if abs(delta) < 0.001:
            continue
        changes.append(
            {
                "d": current["d"],
                "v": current["v"],
                "delta": delta,
                "previous": previous["v"],
            }
        )
    if not changes:
        return []

    phases: list[dict[str, Any]] = []
    current = None
    for change in changes:
        kind = "up" if change["delta"] > 0 else "down"
        if current and current["kind"] == kind:
            current["end"] = change["d"]
            current["end_rate"] = change["v"]
            current["moves"] += 1
        else:
            if current:
                phases.append(current)
            current = {
                "kind": kind,
                "start": change["d"],
                "end": change["d"],
                "start_rate": change["previous"],
                "end_rate": change["v"],
                "moves": 1,
            }
    if current:
        phases.append(current)

    # 最后一个周期如果仍在延续，把终点延伸到最新观测。
    if phases and phases[-1]["end"] < last_date:
        phases[-1]["end"] = last_date
        phases[-1]["ongoing"] = True

    for phase in phases:
        phase.pop("moves", None)

    # 插入零利率平台：上一段结束时利率不高于 0.5%，且空窗不小于半年。
    merged: list[dict[str, Any]] = []
    for index, phase in enumerate(phases):
        merged.append(phase)
        following = phases[index + 1] if index + 1 < len(phases) else None
        gap_end = following["start"] if following else last_date
        if phase["end_rate"] <= 0.25 and (_day(gap_end) - _day(phase["end"])).days >= 180:
            merged.append(
                {
                    "kind": "zero",
                    "start": phase["end"],
                    "end": gap_end,
                    "start_rate": phase["end_rate"],
                    "end_rate": phase["end_rate"],
                    "ongoing": False,
                }
            )

    counts = {"up": 0, "down": 0, "zero": 0}
    names = {"up": "加息", "down": "降息", "zero": "零利率 QE"}
    for phase in merged:
        counts[phase["kind"]] += 1
        phase["label"] = (
            names[phase["kind"]]
            if phase["kind"] == "zero"
            else f"{names[phase['kind']]}{CIRCLED[min(counts[phase['kind']] - 1, len(CIRCLED) - 1)]}"
        )
        phase["range"] = f"{_month_label(phase['start'])}-{_month_label(phase['end'])}"
    return merged


def _monthly_returns(points: list[dict[str, Any]]) -> dict[str, float]:
    buckets: dict[str, float] = {}
    for point in points:
        buckets[str(point["d"])[:7]] = float(point["c"])
    months = sorted(buckets)
    output: dict[str, float] = {}
    for index in range(1, len(months)):
        previous = buckets[months[index - 1]]
        if previous:
            output[months[index]] = (buckets[months[index]] / previous - 1) * 100
    return output


def _average_monthly(
    monthly: dict[str, dict[str, float]], phases: list[dict[str, Any]], kind: str
) -> dict[str, float | None]:
    collected: dict[str, list[float]] = {key: [] for key in monthly}
    seen_months: set[str] = set()
    for phase in phases:
        if phase["kind"] != kind:
            continue
        for month in monthly.get("sh", {}):
            if month in seen_months:
                continue
            if phase["start"][:7] <= month <= phase["end"][:7]:
                seen_months.add(month)
                for key, series in monthly.items():
                    if month in series:
                        collected[key].append(series[month])
    return {
        key: round(sum(values) / len(values), 2) if values else None
        for key, values in collected.items()
    }


def _post_decision(
    series: dict[str, list[dict[str, Any]]],
    steps: list[dict[str, Any]],
    horizon: int = HORIZON,
) -> dict[str, Any]:
    decisions = [item["d"] for item in steps[1:]]
    averages: dict[str, float | None] = {}
    counts: dict[str, int] = {}
    for key, points in series.items():
        if not points:
            counts[key] = 0
            averages[key] = None
            continue
        first_day = points[0]["d"]
        returns = []
        for decision in decisions:
            # 仅统计该指数上市/有观测之后的议息决议，避免把上市前决议误映射到基日。
            if decision < first_day:
                continue
            start = next((index for index, point in enumerate(points) if point["d"] >= decision), None)
            if start is None or start + horizon >= len(points):
                continue
            if (_day(points[start]["d"]) - _day(decision)).days > 14:
                continue
            base = points[start]["c"]
            if base:
                returns.append((points[start + horizon]["c"] / base - 1) * 100)
        counts[key] = len(returns)
        averages[key] = round(sum(returns) / len(returns), 2) if returns else None
    return {"averages": averages, "samples": counts, "horizon": horizon}


def _segment_returns(
    series: dict[str, list[dict[str, Any]]], phases: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    rows = []
    for phase in phases:
        returns = {}
        for key, points in series.items():
            start = _closest(points, phase["start"], after=False)
            end = _closest(points, phase["end"], after=True) or _closest(
                points, phase["end"], after=False
            )
            if start and end and start["c"] and end["d"] >= start["d"]:
                returns[key] = round((end["c"] / start["c"] - 1) * 100, 1)
            else:
                returns[key] = None
        rows.append(
            {
                "label": phase["label"],
                "range": phase["range"],
                "kind": phase["kind"],
                "start": phase["start"],
                "end": phase["end"],
                "returns": returns,
            }
        )
    return rows


def _sample_points(points: list[dict[str, Any]], max_points: int = 600) -> list[dict[str, Any]]:
    """等距抽样并保留首尾，控制传输体积与前端解析成本。"""
    if len(points) <= max_points:
        return points
    step = (len(points) - 1) / (max_points - 1)
    indices = sorted({int(round(index * step)) for index in range(max_points)})
    return [points[index] for index in indices]


def _sample_aligned(
    series_map: dict[str, list[dict[str, Any]]],
    anchor_id: str = "sh",
    max_points: int = 800,
    pin_dates: list[str] | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """按共享锚点交易日历统一抽样，确保晚上市指数（如科创50）与议息边界精确对齐不断裂。"""
    anchor = series_map.get(anchor_id) or next((pts for pts in series_map.values() if pts), [])
    if not anchor:
        return {key: [] for key in series_map}
    sampled_anchor = _sample_points(anchor, max_points=max_points)
    target_dates = {point["d"] for point in sampled_anchor}
    # 保留每个指数自身的首日与末日（例如科创50基日 2019-12-31），不遗漏起止点。
    for pts in series_map.values():
        if pts:
            target_dates.add(pts[0]["d"])
            target_dates.add(pts[-1]["d"])
    # 锚定关键政策决议日与周期边界到最近交易日，消除利率阶梯线与周期阴影带错位。
    for day in pin_dates or ():
        before = _closest(anchor, day, after=False)
        after = _closest(anchor, day, after=True)
        if before:
            target_dates.add(before["d"])
        if after:
            target_dates.add(after["d"])
    return {
        key: [point for point in pts if point["d"] in target_dates]
        for key, pts in series_map.items()
    }


async def transmission() -> dict[str, Any]:
    async def build() -> dict[str, Any]:
        policy_years = max(14, datetime.now().year - 2013)
        *hist_rows, upper, lower = await asyncio.gather(
            *(index_history(index) for index in INDEXES),
            fred.series_external("DFEDTARU", years=policy_years),
            fred.series_external("DFEDTARL", years=policy_years),
        )
        series = {index["id"]: row for index, row in zip(INDEXES, hist_rows)}
        if not any(series.values()):
            return {
                "available": False,
                "note": "A 股指数历史暂不可用。",
            }

        steps = _policy_steps(_policy_mid(upper, lower))
        dates = [point["d"] for points in series.values() for point in points]
        last_date = max(dates) if dates else None
        phases = _policy_phases(steps, last_date) if steps and last_date else []
        monthly = {key: _monthly_returns(points) for key, points in series.items()}

        trimmed = {
            index["id"]: [
                point for point in series.get(index["id"], []) if point["d"] >= START_DATE
            ]
            for index in INDEXES
        }
        post_decision = _post_decision(trimmed, steps)
        stats = {
            "hike_monthly": _average_monthly(monthly, phases, "up"),
            "cut_monthly": _average_monthly(monthly, phases, "down"),
            "post_decision_20d": post_decision["averages"],
            "post_decision_samples": post_decision["samples"],
            "post_decision_horizon": post_decision["horizon"],
        }
        pin_dates = [step["d"] for step in steps] + [
            d for phase in phases for d in (phase["start"], phase["end"])
        ]
        aligned = _sample_aligned(trimmed, anchor_id="sh", max_points=800, pin_dates=pin_dates)
        return {
            "available": bool(phases and trimmed.get("sh")),
            "as_of": last_date,
            "source": "eastmoney+fred",
            "start": START_DATE,
            "indexes": [
                {
                    "id": index["id"],
                    "label": index["label"],
                    "points": aligned.get(index["id"], []),
                }
                for index in INDEXES
            ],
            "policy": {
                "steps": steps,
                "phases": phases,
                "current": {
                    "lower": round(float(lower[-1]["v"]), 2) if lower else None,
                    "upper": round(float(upper[-1]["v"]), 2) if upper else None,
                    "mid": round(steps[-1]["v"], 3) if steps else None,
                },
            },
            "stats": stats,
            "segments": _segment_returns(trimmed, phases),
            "note": "A 股指数为日收盘价（共享交易日历与议息边界精确对齐）；政策利率为目标区间中点。月均为各政策阶段内自然月收益的算术平均；决议后 20 日仅统计各指数上市后的实际利率变动日。阶段按利率变动方向自动划分，最后一个阶段延伸至最新观测。",
        }

    return await cache.get_swr(
        "china:transmission:v7",
        1800,
        build,
        persist=True,
        max_stale=7 * 86400,
    )
