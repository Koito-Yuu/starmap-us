"""On-demand, end-of-day comparisons for the cross-asset macro brief."""

from __future__ import annotations

import asyncio
import logging
import math
from datetime import date, datetime, timedelta, timezone
from statistics import mean, stdev
from typing import Any, NamedTuple

from server.config import CACHE_DIR, CREDIT_SERIES, MACRO_SERIES, MAG7
from server.data import edgar, fomc, fred, hub, releases, research
from server.data.cache import JsonCache
from server.data.clock import ET
from server.data.http import UpstreamError, client_for

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
AUCTION_URL = "https://www.treasurydirect.gov/TA_WS/securities/upcoming"
REPO_URL = "https://markets.newyorkfed.org/api/rp/repo/all/results/last/10.json"
ETFS = ("SPY", "TLT", "RSP", "QQQ", "CPER", "IBIT", "GLD")
RATINGS = {"IG": "ig", "HY": "hy", "BB": "bb", "B": "b", "CCC及以下": "ccc"}
# Match the existing cache windows in macro, market and signals.
FRED = {
    **{
        key: (key, fred.CURVE_WINDOW_YEARS)
        for key in (
            "CFNAIMA3",
            "CPILFESL",
            "PCEPILFE",
            "WALCL",
            "WDTGAL",
            "RRPONTSYD",
            "SOFR",
            "IORB",
            "DFII5",
            "DFII10",
        )
    },
    "USD/JPY": ("DEXJPUS", 1),
    "VIX": ("VIXCLS", 1),
    "DTWEXBGS": ("DTWEXBGS", 2),
    **{name: (CREDIT_SERIES[key], 3) for name, key in RATINGS.items()},
}
LAG = 5
BASELINE = 60
THRESHOLD = 1.5
Point = dict[str, Any]


class Rule(NamedTuple):
    name: str
    left: str
    right: str
    metric: str
    unit: str
    direction: int
    description: str
    spread: bool = True


RULES = (
    Rule("市场宽度", "SPY", "RSP", "SPY − RSP", "pp", 1, "SPY 创近 20 个共同观测日新高，等权 RSP 跑输"),
    Rule("波动与信用", "VIX", "HY", "VIX 变化", "%", -1, "VIX 回落，高收益债利差未收窄", False),
    Rule("科技与铜", "QQQ", "CPER", "QQQ − CPER", "pp", 1, "科技股代理 QQQ 上涨，铜期货基金 CPER 未涨"),
    Rule(
        "信用分层",
        "CCC及以下",
        "BB",
        "低评级与 BB 的利差变化之差",
        "bp",
        1,
        "CCC 及以下利差走阔，BB 利差未扩大",
    ),
    Rule(
        "日元与波动",
        "USD/JPY",
        "VIX",
        "美元兑日元变化",
        "%",
        -1,
        "日元升值且 VIX 上升，仅观察套息压力",
        False,
    ),
    Rule("比特币与黄金", "IBIT", "GLD", "IBIT − GLD", "pp", -1, "比特币 ETF 下跌，黄金 ETF 未跌"),
)


def _points(rows: list[Point], cutoff: date, *, etf: bool = False, daily: bool = True) -> list[Point]:
    """Normalize by observation date, never filling missing legs or using an intraday bar."""
    values = {}
    for row in rows:
        try:
            day = date.fromisoformat(row["t"][:10] if etf else row["d"])
            value = float(row["c"] if etf else row["v"])
        except (KeyError, TypeError, ValueError):
            continue
        if day <= cutoff and (not daily or day.weekday() < 5) and math.isfinite(value):
            if not etf or value > 0:
                values[day.isoformat()] = value
    return [{"d": d, "v": values[d]} for d in sorted(values)]


def _change(name: str, before: float, after: float) -> float | None:
    if name in RATINGS:
        return round(after - before, 4)  # OAS is already in basis points
    if before <= 0 or after <= 0:
        return None
    return (after / before - 1) * 100


def _direction(rule: Rule, left: float, right: float, at_high: bool) -> bool:
    if rule.left == "SPY":
        return at_high and left > right
    if rule.left == "USD/JPY":
        return left < 0 < right
    return left * rule.direction > 0 and right * rule.direction <= 0


def _comparison(rule: Rule, data: dict[str, list[Point]], stale: set[str], today: date) -> Point:
    pairs = fred._align_pairs(data.get(rule.left, []), data.get(rule.right, []))
    pairs = pairs[-(2 * BASELINE + LAG) :]
    result = {
        **rule._asdict(),
        "status": "insufficient",
        "as_of": pairs[-1]["d"] if pairs else None,
        "sample": len(pairs),
        "history": [],
        "scores": [],
        "z": None,
        "left_unit": "bp" if rule.left in RATINGS else "%",
        "right_unit": "bp" if rule.right in RATINGS else "%",
    }
    if len(pairs) <= LAG:
        return result
    history = []
    for idx, (start, end) in enumerate(zip(pairs, pairs[LAG:]), LAG):
        a = _change(rule.left, start["left"], end["left"])
        b = _change(rule.right, start["right"], end["right"])
        span = (date.fromisoformat(end["d"]) - date.fromisoformat(start["d"])).days
        if a is None or b is None or span > 12:
            history.clear()
            continue
        at_high = (rule.left == "SPY" and idx >= 19
                   and end["left"] > max(p["left"] for p in pairs[idx - 19:idx]))
        history.append({"d": end["d"], "v": a - b if rule.spread else a,
                        "matches": _direction(rule, a, b, at_high)})
    if not history:
        return result
    # Recompute historical thresholds with each date's own trailing sample.
    sensitivity = {1.0: 0, THRESHOLD: 0, 2.0: 0}
    evaluated = 0
    for i in range(BASELINE, len(history)):
        sample = [p["v"] for p in history[i - BASELINE:i]]
        std = stdev(sample)
        score = (history[i]["v"] - mean(sample)) / std if std >= 1e-9 else None
        if score is not None:
            evaluated += 1
            if history[i]["matches"]:
                for level in sensitivity:
                    if score * rule.direction >= level:
                        sensitivity[level] += 1
        result["scores"].append({"d": history[i]["d"], "v": round(score, 3) if score is not None else None})
    history = history[-BASELINE - 1:]
    result.update(
        start=pairs[-LAG - 1]["d"],
        left_change=round(a, 3),
        right_change=round(b, 3),
        history=[{"d": p["d"], "v": round(p["v"], 4)} for p in history],
    )
    age = (today - date.fromisoformat(pairs[-1]["d"])).days
    if age > 7 or stale.intersection((rule.left, rule.right)):
        result["status"] = "stale"
        return result
    # Score against the preceding observations only. A flat window has no z-score.
    baseline = [p["v"] for p in history[:-1]]
    if len(baseline) != BASELINE or (sigma := stdev(baseline)) < 1e-9:
        return result
    center = mean(baseline)
    z = (history[-1]["v"] - center) / sigma
    matches = history[-1]["matches"]
    extreme = z * rule.direction >= THRESHOLD
    result.update(
        z=round(z, 3),
        evaluated=evaluated,
        sensitivity=[{"level": level, "count": count} for level, count in sensitivity.items()],
        mean=round(center, 5),
        sigma=round(sigma, 5),
        threshold=round(center + rule.direction * THRESHOLD * sigma, 4),
        condition_met=matches,
        threshold_met=extreme,
        status="alert" if matches and extreme else "normal",
    )
    return result


def _repo_days(payload: Point) -> list[Point]:
    """Sum accepted USD across distinct overnight full-allotment operations."""
    days: dict[str, dict[str, float]] = {}
    for row in (payload.get("repo") or {}).get("operations") or []:
        if (
            row.get("auctionStatus"),
            row.get("operationType"),
            row.get("operationMethod"),
            row.get("term"),
        ) != ("Results", "Repo", "Full Allotment", "Overnight"):
            continue
        try:
            day = date.fromisoformat(row["operationDate"]).isoformat()
            amount = float(row["totalAmtAccepted"])
        except (TypeError, ValueError, KeyError):
            continue
        if row.get("operationId") and math.isfinite(amount) and amount >= 0:
            days.setdefault(day, {})[row["operationId"]] = amount
    return [
        {"d": day, "v": round(sum(items.values()) / 1e9, 6), "sessions": len(items)}
        for day, items in sorted(days.items())
    ]


async def _repo() -> list[Point]:
    async def fetch() -> list[Point]:
        payload = await client_for("nyfed").get_json(REPO_URL, timeout=6, retries=0)
        days = _repo_days(payload)
        if not days:
            raise UpstreamError("No completed overnight repo operations")
        return days

    return await cache.get("nyfed:repo:v1", 900, fetch)


def _auction_events(rows: list[Point]) -> list[Point]:
    events = {}
    for row in rows:
        if not isinstance(row, dict) or not row.get("cusip") or not row.get("securityTerm"):
            continue
        try:
            day = date.fromisoformat(row["competitiveAuctionCloseDate"][:10]).isoformat()
        except (TypeError, ValueError, KeyError):
            continue
        term = row["securityTerm"].replace("-Week", " 周").replace("-Year", " 年").replace("-Month", " 个月")
        events[(day, row["cusip"])] = {
            "date": day, "name": f"{term}美债拍卖", "cusip": row["cusip"],
            "url": "https://www.treasurydirect.gov/auctions/upcoming/",
            "time": row.get("competitiveAuctionCloseTime"),
        }
    return list(events.values())


async def _auctions() -> list[Point]:
    async def fetch() -> list[Point]:
        rows = await client_for("treasury").get_json(AUCTION_URL, timeout=5, retries=0)
        events = _auction_events(rows)
        if not events:
            raise UpstreamError("Missing Treasury auction dates")
        return events

    return await cache.get("treasury:auctions:v1", 3600, fetch, allow_stale=False)


def _calendar(fed: Point, bea: Point, today: date, auctions: list[Point] | None = None) -> Point:
    upcoming = []
    missing = []
    for label, days, url in (
        ("FOMC 决议", [item["date"] for item in fed.get("meetings", [])], fomc.CALENDAR_URL),
        ("PCE 发布", [bea.get("next_release")], releases.SCHEDULE_URL),
    ):
        future = sorted(d for d in days if d and d >= today.isoformat())
        if not future:
            missing.append(label)
        for day in future:
            delta = (date.fromisoformat(day) - today).days
            if delta < 14:
                upcoming.append({"name": label, "date": day, "days": delta, "url": url})
    for event in auctions or []:
        delta = (date.fromisoformat(event["date"]) - today).days
        if 0 <= delta < 14:
            upcoming.append({**event, "days": delta})
    return {"events": sorted(upcoming, key=lambda e: e["date"]), "missing": missing}


def _snapshot(data: dict[str, list[Point]], stale: set[str], today: date) -> Point:
    def series(key: str) -> list[Point]:
        return data.get(key, [])

    def spread(a: str, b: str, scale: float = 1) -> list[Point]:
        return [
            {"d": p["d"], "v": round(p["v"] * scale, 2)} for p in fred._spread_points(series(a), series(b))
        ]

    cycle_pce = fred._cycle_analysis(
        series("CFNAIMA3"), fred._yoy(series("PCEPILFE")), inflation_label="核心 PCE 同比"
    )
    cycle_cpi = fred._cycle_analysis(
        series("CFNAIMA3"), fred._yoy(series("CPILFESL")), inflation_label="核心 CPI 同比"
    )
    use_pce = bool(cycle_pce["trail"])
    cycle = cycle_pce if use_pce else cycle_cpi
    net, _ = fred._liquidity_series(series("WALCL"), series("WDTGAL"), series("RRPONTSYD"), [])
    funding = spread("SOFR", "IORB", 100)
    credit = []
    layers = {name: series(name) for name in RATINGS}
    layers["CCC及以下 − BB"] = spread("CCC及以下", "BB")
    for name, items in layers.items():
        credit.append(
            {
                "name": name,
                "as_of": fred._date(items),
                "value": fred._value(items),
                "change": fred._delta(items, LAG),
                "percentile": fred._percentile(items, min_obs=20),
                "points": items[-BASELINE:],
                "stale": name in stale if name in RATINGS else bool(stale.intersection(("CCC及以下", "BB"))),
            }
        )
    return {
        "markets": research.markets(data, stale, today),
        "dollar": research.dollar_model(data, stale, today),
        "cycle": {
            **{k: cycle[k] for k in ("label", "phase", "as_of", "current", "momentum", "inflation_label")},
            "anchor": "core_pce" if use_pce else "core_cpi",
            "core_cpi": {k: cycle_cpi[k] for k in ("label", "as_of", "current")},
        },
        "liquidity": {
            "as_of": fred._date(net), "value": fred._value(net), "change": fred._delta(net, 4),
            "change_13w": fred._delta(net, 13),
            "start": net[-5]["d"] if len(net) >= 5 else None, "points": net[-52:],
            "bridge": research.liquidity_bridge(data, net),
            "bridge_13w": research.liquidity_bridge(data, net, 13),
        },
        "funding": {
            "as_of": fred._date(funding),
            "value": fred._value(funding),
            "above": sum(p["v"] > 0 for p in funding[-20:]),
            "sample": min(len(funding), 20),
            "percentile": fred._percentile(funding, min_obs=10),
            "points": funding[-BASELINE:],
        },
        "real_rates": {
            "DFII5": fred._last(series("DFII5")),
            "DFII10": fred._last(series("DFII10")),
            "slope_10s5s": fred._last(spread("DFII10", "DFII5")),
        },
        "credit": credit,
        "lag": LAG,
        "baseline": BASELINE,
        "threshold": THRESHOLD,
        "radar": [_comparison(rule, data, stale, today) for rule in RULES],
    }


async def _collect(jobs: dict[str, Any], timeout: float) -> dict[str, Any]:
    async def one(key, job):
        try:
            return await asyncio.wait_for(job, timeout=timeout)
        except Exception as exc:
            logger.warning("Macro brief %s unavailable: %s", key, exc)
            return None

    results = await asyncio.gather(*(one(k, v) for k, v in jobs.items()))
    return dict(zip(jobs, results))


def _utc(timestamp: float | None) -> str | None:
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec="seconds") if timestamp else None


def _closed_bars(history: Point, cutoff: date) -> list[Point]:
    # A cached bar collected during the session is still unfinished after 16:00.
    if history.get("fetched_at"):
        fetched = datetime.fromtimestamp(history["fetched_at"], ET)
        cutoff = min(cutoff, fetched.date() if fetched.hour >= 16 else fetched.date() - timedelta(days=1))
    return _points(history.get("bars", []), cutoff, etf=True)


def compare_etfs(histories: dict[str, Point], now: datetime) -> Point:
    """Compare actual ETF closes, retaining the legacy overview keys for API clients."""
    cutoff = now.date() if now.hour >= 16 else now.date() - timedelta(days=1)
    values = {}
    details = {}
    for key, history in histories.items():
        rows = _closed_bars(history, cutoff)
        if len(rows) < 3:
            continue
        values[key] = {row["d"]: row["v"] for row in rows}
        details[key] = {
            "symbol": history["symbol"],
            "source": history.get("source"),
            "basis": history.get("basis"),
            "stale": bool(history.get("stale")),
        }
    common = sorted(set.intersection(*(set(v) for v in values.values())))[-60:] if values else []
    if len(common) < 3:
        return {}
    return {
        "sparklines": {key: [prices[d] for d in common] for key, prices in values.items()},
        "trend_dates": common,
        "trend_details": details,
    }


async def _build(now: datetime) -> Point:
    today = now.date()
    cutoff = today if now.hour >= 16 else today - timedelta(days=1)
    raw = await _collect(
        {
            **{name: fred.series_raw(sid, years) for name, (sid, years) in FRED.items()},
            **{symbol: hub.daily_history(symbol, 200, wait_refresh=True) for symbol in ETFS},
            "repo": _repo(),
            "auctions": _auctions(),
            "fed": fomc.calendar(),
            "bea": releases.pce_release(),
        },
        timeout=10,
    )
    data, sources, stale = {}, {}, set()
    for name, (sid, years) in FRED.items():
        meta = MACRO_SERIES[sid]
        rows = raw[name]
        if rows is None:
            rows = await asyncio.to_thread(fred.cached_series, sid, years)
        metadata = (await asyncio.to_thread(fred.cache.metadata, fred.series_key(sid, years), meta["ttl"])
                    if rows and fred.cache.enabled else {})
        if rows and (raw[name] is None or metadata.get("stale")):
            stale.add(name)
        daily = meta["freq"] == "d"
        points = _points((rows or [])[-240:], cutoff if daily else today, daily=daily)
        if name in RATINGS:
            points = [{"d": p["d"], "v": round(p["v"] * 100, 2)} for p in points]
        data[name] = points
        sources[name] = {
            "source": f"FRED · {sid}", "url": meta["source_url"], "as_of": fred._date(points),
            "fetched_at": _utc(metadata.get("fetched_at")), "frequency": meta["freq"],
            "unit": "bp" if name in RATINGS else meta["unit"],
        }
    for symbol in ETFS:
        history = raw[symbol] or {}
        if history.get("stale"):
            stale.add(symbol)
        data[symbol] = _closed_bars(history, cutoff)
        sources[symbol] = {
            "source": history.get("source"),
            "basis": history.get("basis"),
            "fetched_at": _utc(history.get("fetched_at")), "frequency": "d", "unit": "USD",
            "as_of": fred._date(data[symbol]),
        }
    repos = [p for p in raw["repo"] or [] if p["d"] <= cutoff.isoformat()]
    repo_meta = await asyncio.to_thread(cache.metadata, "nyfed:repo:v1", 900) if repos else {}
    sources["隔夜回购"] = {
        "source": "New York Fed", "url": REPO_URL, "as_of": fred._date(repos),
        "fetched_at": _utc(repo_meta.get("fetched_at")), "frequency": "d", "unit": "billion USD",
    }
    if repos and cache.enabled and not cache.peek("nyfed:repo:v1")[0]:
        stale.add("隔夜回购")
    for name, source in sources.items():
        if source["frequency"] == "d" and source["as_of"] and (today - date.fromisoformat(source["as_of"])).days > 7:
            stale.add(name)
    calendar = _calendar(raw["fed"] or {}, raw["bea"] or {}, today, raw["auctions"])
    if not raw["auctions"]:
        calendar["missing"].append("美债拍卖")
    return {
        **_snapshot(data, stale, today),
        "generated_at": now.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "cutoff": cutoff.isoformat(),
        "sources": sources,
        "stale": sorted(stale),
        "missing": [name for name, item in sources.items() if not item["as_of"]],
        "repo": fred._last(repos),
        "calendar": calendar,
    }


async def overview() -> Point:
    now = datetime.now(ET)
    # Keep the pre-close and post-close views separate across the cache boundary.
    key = f"brief:{now.date()}:{now.hour >= 16}"
    return await cache.get(key, 60, lambda: _build(now), persist=False)


def _capital_row(symbol: str, row: Point | None) -> Point:
    if not row or any(row.get(k) is None for k in ("capex", "ocf", "fcf", "date")):
        return {"symbol": symbol, "available": False}
    capex = abs(row["capex"])
    prior = row.get("prior_capex")
    ocf, fcf = row["ocf"], row["fcf"]
    buybacks, dividends = row.get("buybacks"), row.get("dividends")
    returned = None if buybacks is None or dividends is None else abs(buybacks) + abs(dividends)
    return {
        "symbol": symbol,
        "available": True,
        "date": row["date"],
        "capex": capex,
        "ocf": ocf,
        "fcf": fcf,
        "capex_yoy": round((capex / abs(prior) - 1) * 100, 2) if prior else None,
        "capex_to_ocf": round(capex / ocf * 100, 2) if ocf > 0 else None,
        "returned": returned,
        "buybacks": abs(buybacks) if buybacks is not None else None,
        "dividends": abs(dividends) if dividends is not None else None,
        "cash_after_returns": fcf - returned if returned is not None else None,
        "history": row.get("history", []),
        "long_term_debt": row.get("long_term_debt"),
        "payout": round(returned / fcf * 100, 2) if returned is not None and fcf > 0 else None,
    }


async def capital() -> Point:
    rows = await _collect({s: edgar.latest_fcf(s) for s in MAG7}, timeout=30)
    return {"source": "SEC EDGAR · Companyfacts", "items": [_capital_row(s, rows[s]) for s in MAG7]}
