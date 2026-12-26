from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Query

from server.config import MACRO_SERIES
from server.data import brief, china, fomc, fred, official, releases

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/macro", tags=["macro"])


@router.get("/brief")
async def cross_asset_brief() -> dict[str, Any]:
    return await brief.overview()


@router.get("/capital")
async def capital_spending() -> dict[str, Any]:
    return await brief.capital()


@router.get("/series/{series_id}")
async def macro_series(series_id: str, years: int = Query(10, ge=1, le=12)) -> dict[str, Any]:
    series_id = series_id.upper()
    if series_id not in MACRO_SERIES:
        raise HTTPException(status_code=404, detail="未收录该宏观序列")
    # Reuse the full-resolution overview cache when it covers the requested window.
    meta = MACRO_SERIES[series_id]
    overview_years = fred.overview_window(series_id)
    window = overview_years if meta["overview"] and years <= overview_years else years
    points = await fred.series_raw(series_id, window)
    return {"id": series_id, **meta, "points": fred._window(points, years, max_points=len(points))}


@router.get("/overview")
async def overview() -> dict[str, Any]:
    async def load_fomc() -> dict[str, Any]:
        try:
            return await asyncio.wait_for(fomc.briefing(), timeout=18)
        except Exception as exc:
            logger.warning("FOMC briefing unavailable: %s", exc)
            return {
                "available": False,
                "source": "Federal Reserve Board",
                "error": str(exc),
                "upcoming": [],
                "latest_statement": None,
            }

    async def load_macro() -> dict[str, Any]:
        try:
            return await asyncio.wait_for(fred.macro_overview(), timeout=30)
        except asyncio.TimeoutError:
            logger.warning("macro overview timed out; falling back to persisted cache")
            cached = fred.cached_overview()
            if not cached:
                raise HTTPException(status_code=503, detail="宏观数据源暂时不可用，请稍后重试")
            cached = dict(cached)
            cached["_cache"] = {**(cached.get("_cache") or {}), "degraded": True}
            return cached

    macro, fed, ebp, ofr = await asyncio.gather(
        load_macro(),
        load_fomc(),
        official.fed_ebp(15),
        official.ofr_fsi(10),
    )
    fed["policy"] = macro.get("policy") or {}
    macro["fomc"] = fed
    macro["official_feeds"] = {"ebp": ebp, "ofr_fsi": ofr}
    return macro


@router.get("/fomc")
async def fomc_briefing() -> dict[str, Any]:
    return await fomc.briefing()


@router.get("/china-transmission")
async def china_transmission() -> dict[str, Any]:
    return await china.transmission()


@router.get("/pce-release")
async def pce_release() -> dict[str, Any]:
    """PCE 发布日期标注：最近一期实际发布日与下一期日程（BEA）。"""
    return await releases.pce_release()
