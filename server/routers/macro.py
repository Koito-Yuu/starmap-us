from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import APIRouter, HTTPException

from server.data import china, fomc, fred, releases

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/macro", tags=["macro"])


@router.get("/overview")
async def overview() -> dict[str, Any]:
    async def load_fomc() -> dict[str, Any]:
        try:
            return await asyncio.wait_for(fomc.briefing(), timeout=12)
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

    macro, fed = await asyncio.gather(load_macro(), load_fomc())
    fed["policy"] = macro.get("policy") or {}
    macro["fomc"] = fed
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
