from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from server.data import stability

router = APIRouter(prefix="/api/stability", tags=["stability"])


@router.get("/overview")
async def stability_overview() -> dict[str, Any]:
    return await stability.overview()
