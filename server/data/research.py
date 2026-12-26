"""Research transforms on dated, end-of-day observations. No interpolation."""

from __future__ import annotations

from datetime import date
from math import sqrt
from statistics import correlation, stdev
from typing import Any

import numpy as np

Point = dict[str, Any]
Series = dict[str, list[Point]]
ASSETS = ("SPY", "TLT", "USD/JPY", "GLD", "IBIT")
WINDOWS = (20, 60, 120)


def _aligned(data: Series, names: list[str] | tuple[str, ...]) -> tuple[list[str], dict[str, list[float]]]:
    """Keep only the latest continuous segment, using the same dates for every leg."""
    if not names:
        return [], {}
    maps = {k: {p["d"]: p["v"] for p in data.get(k, [])} for k in names}
    days = sorted(set.intersection(*(set(m) for m in maps.values())))
    for i in range(len(days) - 1, 0, -1):
        if (date.fromisoformat(days[i]) - date.fromisoformat(days[i - 1])).days > 7:
            days = days[i:]
            break
    return days, {k: [m[d] for d in days] for k, m in maps.items()}


def _returns(values: list[float]) -> list[float]:
    return [(b / a - 1) * 100 for a, b in zip(values, values[1:])]


def _risk(values: list[float]) -> Point:
    peak = values[0]
    drawdown = 0.0
    for value in values:
        peak = max(peak, value)
        drawdown = min(drawdown, value / peak - 1)
    total_ret = values[-1] / values[0] - 1
    vol = stdev(_returns(values)) * sqrt(252)
    periods = max(1, len(values) - 1)
    ann_ret = ((1 + total_ret) ** (252 / periods) - 1) * 100 if total_ret > -1 else None
    return {
        "return": round(total_ret * 100, 4),
        "volatility": round(vol, 4),
        "drawdown": round(drawdown * 100, 4),
        "return_vol_ratio": round(ann_ret / vol, 2) if ann_ret is not None and vol > 1e-6 else None,
        "calmar": round(ann_ret / abs(drawdown * 100), 2) if ann_ret is not None and drawdown < -1e-6 else None,
    }


def markets(data: Series, stale: set[str], today: date) -> Point:
    """Individual observations remain available even when ineligible for the common panel."""
    assets, eligible = [], []
    for key in ASSETS:
        points = [p for p in data.get(key, []) if p["v"] > 0][-180:]
        last = points[-1] if points else {}
        old = key in stale or bool(points and (today - date.fromisoformat(last["d"])).days > 7)
        days, series = _aligned({key: points}, [key])
        values = series[key]
        points = points[-len(days):] if days else []
        if not old and len(days) > WINDOWS[0]:
            eligible.append(key)
        assets.append({
            "id": key, "points": points, "value": last.get("v"), "as_of": last.get("d"),
            "stale": old, "change": round(_returns(values[-2:])[0], 4) if len(values) >= 2 else None,
            "risk": {str(w): _risk(values[-w - 1:]) for w in WINDOWS if len(days) > w},
        })

    clean = {item["id"]: item["points"] for item in assets}
    dates, aligned = _aligned(clean, eligible)
    if dates and (today - date.fromisoformat(dates[-1])).days > 7:
        dates, aligned = [], {}
    windows = {}
    for w in WINDOWS:
        if len(dates) <= w:
            continue
        returns = {key: _returns(v[-w - 1:]) for key, v in aligned.items()}
        variable = {k for k, values in returns.items() if stdev(values) > 1e-10}
        windows[str(w)] = {
            "start": dates[-w - 1], "as_of": dates[-1],
            "risk": {k: _risk(v[-w - 1:]) for k, v in aligned.items()},
            "corr": {
                a: {b: round(correlation(returns[a], returns[b]), 4)
                    if a in variable and b in variable else None for b in eligible}
                for a in eligible
            },
        }
    return {
        "assets": assets, "dates": dates[-121:],
        "values": {k: v[-121:] for k, v in aligned.items()}, "windows": windows,
    }


def liquidity_bridge(data: Series, net: list[Point], back: int = 4) -> list[Point]:
    """Signed contributions to the N-observation change on common Wednesdays."""
    if back < 1 or len(net) <= back:
        return []
    result = []
    for key, weight in (("WALCL", .001), ("WDTGAL", -.001), ("RRPONTSYD", -1)):
        m = {p["d"]: p["v"] for p in data[key]}
        before, after = m[net[-1 - back]["d"]], m[net[-1]["d"]]
        result.append({
            "id": key, "value": round(after * abs(weight), 3),
            "contribution": round((after - before) * weight, 3),
        })
    return result


def dollar_model(data: Series, stale: set[str], today: date) -> Point:
    """OLS on past daily returns only. Use current observed drivers for a conditional decomposition."""
    factors = ("DFII10", "VIX", "CPER")
    keys = ("DTWEXBGS", *factors)
    dates, x = _aligned(data, keys)
    result = {"as_of": dates[-1] if dates else None, "windows": {}, "sample": max(0, len(dates) - 1)}
    if not dates or any(min(x[k]) <= 0 for k in ("DTWEXBGS", "VIX", "CPER")):
        return result
    if stale.intersection(keys) or (today - date.fromisoformat(dates[-1])).days > 7:
        return {**result, "stale": True}
    y = np.array(_returns(x["DTWEXBGS"]))
    design = np.column_stack((np.ones(len(y)), np.diff(x["DFII10"]) * 100,
                              _returns(x["VIX"]), _returns(x["CPER"])))
    names = ("constant", *factors)
    for w in (60, 120):
        if len(y) <= w:
            continue
        train = design[-w - 1:-1]
        target = y[-w - 1:-1]
        beta, _, rank, _ = np.linalg.lstsq(train, target, rcond=None)
        sst = float(np.sum((target - target.mean()) ** 2))
        if rank < train.shape[1] or sst < 1e-12:
            continue
        sse = float(np.sum((target - train @ beta) ** 2))
        sigma = sqrt(sse / (w - rank))
        r2 = 1 - sse / sst
        adj_r2 = 1 - (1 - r2) * (w - 1) / (w - rank)
        components = design[-1] * beta
        residual = float(y[-1] - components.sum())
        xtx_inv = np.linalg.pinv(train.T @ train)
        diag = np.diag(xtx_inv)
        leverage = float(design[-1] @ xtx_inv @ design[-1])
        t_stats = {
            k: round(float(b) / (sigma * sqrt(float(d))), 2)
            if sigma > 1e-9 and d > 0 else None
            for k, b, d in zip(names, beta, diag)
        }
        pred_se = sigma * sqrt(1.0 + max(0.0, leverage)) if sigma > 1e-9 else None
        result["windows"][str(w)] = {
            "start": dates[-w - 2], "train_end": dates[-2],
            "actual": round(float(y[-1]), 6), "residual": round(residual, 6),
            "residual_scale": round(residual / sigma, 3) if sigma > 1e-9 else None,
            "studentized_residual": round(residual / pred_se, 3) if pred_se and pred_se > 1e-9 else None,
            "leverage": round(max(0.0, leverage), 4),
            "sigma": round(sigma, 6),
            "r2": round(r2, 4),
            "adj_r2": round(adj_r2, 4),
            "betas": {k: round(float(b), 6) for k, b in zip(names, beta)},
            "t_stats": t_stats,
            "contributions": {k: round(float(v), 6) for k, v in zip(names, components)},
        }
    return result
