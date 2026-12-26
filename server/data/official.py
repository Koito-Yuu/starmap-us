"""Official central-bank & regulatory research model outputs (free CSV feeds).

Fetches, parses, and caches transparent published research series so Starmap
never fabricates synthetic black-box risk indices:
- OFR Financial Stress Index (Office of Financial Research, daily 5-factor decomposition)
- Federal Reserve Board Excess Bond Premium (Gilchrist & Zakrajsek, monthly EBP / GZ spread / 12M recession model)
"""

from __future__ import annotations

import csv
import io
import logging
from datetime import datetime, timedelta
from typing import Any

from server.config import CACHE_DIR, FRED_HEADERS
from server.data.cache import shared_cache
from server.data.http import UpstreamError, http

logger = logging.getLogger(__name__)
cache = shared_cache(CACHE_DIR)

OFR_FSI_URL = "https://www.financialresearch.gov/financial-stress-index/data/fsi.csv"
FED_EBP_URL = "https://www.federalreserve.gov/econres/notes/feds-notes/ebp_csv.csv"


def _num(raw: Any) -> float | None:
    text = str(raw or "").strip()
    if not text or text in {".", "NA", "NaN", "null"}:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def _percentile(values: list[float], target: float | None) -> float | None:
    if target is None or len(values) < 12:
        return None
    return round(sum(1 for v in values if v <= target) / len(values) * 100.0, 1)


def parse_ofr_fsi_csv(text: str, *, years: int = 10) -> dict[str, Any]:
    """Parse OFR Financial Stress Index CSV into structured latest decomposition + weekly series."""
    reader = csv.DictReader(io.StringIO(text.strip()))
    cutoff = (datetime.now() - timedelta(days=int(years * 365.25))).strftime("%Y-%m-%d")
    all_rows: list[dict[str, Any]] = []
    for row in reader:
        day = (row.get("Date") or "").strip()[:10]
        total = _num(row.get("OFR FSI"))
        if not day or total is None:
            continue
        all_rows.append(
            {
                "d": day,
                "fsi": round(total, 3),
                "credit": _num(row.get("Credit")),
                "equity": _num(row.get("Equity valuation")),
                "safe_assets": _num(row.get("Safe assets")),
                "funding": _num(row.get("Funding")),
                "volatility": _num(row.get("Volatility")),
                "us": _num(row.get("United States")),
                "adv": _num(row.get("Other advanced economies")),
                "em": _num(row.get("Emerging markets")),
            }
        )
    if not all_rows:
        return {"available": False, "series": []}
    all_rows.sort(key=lambda item: item["d"])
    window = [r for r in all_rows if r["d"] >= cutoff] or all_rows[-252:]
    latest = all_rows[-1]
    prev_w = all_rows[-6] if len(all_rows) >= 6 else None
    hist_vals = [r["fsi"] for r in all_rows]
    # Downsample daily series to weekly (every 5th obs + latest) to keep payload light & crisp.
    step = 5 if len(window) > 350 else 1
    sampled = window[::step]
    if sampled[-1]["d"] != window[-1]["d"]:
        sampled.append(window[-1])

    def _r3(v: float | None) -> float | None:
        return round(v, 3) if v is not None else None

    return {
        "available": True,
        "source": "Office of Financial Research (OFR)",
        "url": "https://www.financialresearch.gov/financial-stress-index/",
        "as_of": latest["d"],
        "latest": {
            "fsi": latest["fsi"],
            "delta_1w": round(latest["fsi"] - prev_w["fsi"], 3) if prev_w else None,
            "percentile_all": _percentile(hist_vals, latest["fsi"]),
            "components": [
                {"key": "credit", "label": "信用利差", "value": _r3(latest["credit"])},
                {"key": "equity", "label": "股票估值", "value": _r3(latest["equity"])},
                {"key": "safe_assets", "label": "避险资产", "value": _r3(latest["safe_assets"])},
                {"key": "funding", "label": "美元融资", "value": _r3(latest["funding"])},
                {"key": "volatility", "label": "跨资产波动", "value": _r3(latest["volatility"])},
            ],
            "regions": {
                "us": _r3(latest["us"]),
                "adv": _r3(latest["adv"]),
                "em": _r3(latest["em"]),
            },
        },
        "series": [
            {
                "d": r["d"],
                "v": r["fsi"],
                "credit": _r3(r["credit"]),
                "equity": _r3(r["equity"]),
                "safe_assets": _r3(r["safe_assets"]),
                "funding": _r3(r["funding"]),
                "volatility": _r3(r["volatility"]),
            }
            for r in sampled
        ],
    }


def parse_fed_ebp_csv(text: str, *, years: int = 15) -> dict[str, Any]:
    """Parse Fed Board Excess Bond Premium CSV (Gilchrist-Zakrajsek credit risk appetite + 12M prob)."""
    reader = csv.DictReader(io.StringIO(text.strip()))
    cutoff = (datetime.now() - timedelta(days=int(years * 365.25))).strftime("%Y-%m-%d")
    all_rows: list[dict[str, Any]] = []
    for row in reader:
        day = (row.get("date") or "").strip()[:10]
        ebp = _num(row.get("ebp"))
        gz = _num(row.get("gz_spread"))
        prob = _num(row.get("est_prob"))
        if not day or ebp is None:
            continue
        all_rows.append(
            {
                "d": day,
                "ebp": round(ebp, 3),
                "gz_spread": round(gz, 3) if gz is not None else None,
                "rec_prob_12m": round(prob * 100.0, 1) if prob is not None else None,
            }
        )
    if not all_rows:
        return {"available": False, "series": []}
    all_rows.sort(key=lambda item: item["d"])
    window = [r for r in all_rows if r["d"] >= cutoff] or all_rows[-120:]
    latest = all_rows[-1]
    prev = all_rows[-2] if len(all_rows) >= 2 else None
    hist_ebp = [r["ebp"] for r in all_rows]
    return {
        "available": True,
        "source": "Federal Reserve Board (FEDS Notes · Gilchrist-Zakrajsek)",
        "url": "https://www.federalreserve.gov/econres/notes/feds-notes/updating-the-recession-risk-and-the-excess-bond-premium-20161006.html",
        "as_of": latest["d"],
        "latest": {
            "ebp": latest["ebp"],
            "delta_1m": round(latest["ebp"] - prev["ebp"], 3) if prev else None,
            "gz_spread": latest["gz_spread"],
            "rec_prob_12m": latest["rec_prob_12m"],
            "percentile_all": _percentile(hist_ebp, latest["ebp"]),
        },
        "series": window,
    }


async def ofr_fsi(years: int = 10) -> dict[str, Any]:
    key = f"official:ofr-fsi:v1:{years}"

    async def factory() -> dict[str, Any]:
        text = await http.get_text(OFR_FSI_URL, headers=FRED_HEADERS, timeout=12, retries=1)
        parsed = parse_ofr_fsi_csv(text, years=years)
        if not parsed.get("available"):
            raise UpstreamError("OFR FSI CSV empty")
        return parsed

    try:
        return await cache.get_swr(key, 6 * 3600, factory, persist=True, max_stale=7 * 24 * 3600)
    except Exception as exc:
        logger.warning("OFR FSI unavailable: %s", exc)
        return {"available": False, "series": [], "error": str(exc)}


async def fed_ebp(years: int = 15) -> dict[str, Any]:
    key = f"official:fed-ebp:v1:{years}"

    async def factory() -> dict[str, Any]:
        text = await http.get_text(FED_EBP_URL, headers=FRED_HEADERS, timeout=12, retries=1)
        parsed = parse_fed_ebp_csv(text, years=years)
        if not parsed.get("available"):
            raise UpstreamError("Fed EBP CSV empty")
        return parsed

    try:
        return await cache.get_swr(key, 12 * 3600, factory, persist=True, max_stale=14 * 24 * 3600)
    except Exception as exc:
        logger.warning("Fed EBP unavailable: %s", exc)
        return {"available": False, "series": [], "error": str(exc)}
