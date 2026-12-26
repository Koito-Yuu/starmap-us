from __future__ import annotations

import argparse
import asyncio
import logging
import mimetypes
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from server.config import WEB_DIR
from server.data import eastmoney, hub
from server.data.http import UpstreamError, close_all
from server.routers import compare, funds, macro, market, portfolio, screener, signals, stability, stocks, volatility, watchlist

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("starmap")
# httpx 默认把每个请求都写到 INFO，几百个上游请求会淹没日志并拖慢事件循环。
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

mimetypes.add_type("font/woff2", ".woff2")


@asynccontextmanager
async def lifespan(app: FastAPI):
    async def warm_one(label: str, factory, timeout: float = 45.0) -> None:
        try:
            await asyncio.wait_for(factory(), timeout=timeout)
            logger.info("%s预热完成", label)
        except asyncio.TimeoutError:
            logger.warning("%s预热超时（%.0fs）", label, timeout)
        except Exception as exc:
            logger.warning("%s预热失败：%s", label, exc)

    async def warm() -> None:
        await asyncio.gather(
            warm_one("基准 SPY 日线", lambda: hub.daily_history("SPY", 620, ttl=1800), 15.0),
            warm_one("风格因子 ETF", lambda: asyncio.gather(*(hub.daily_history(s, 780, ttl=3600) for s in ("IWM", "IWD", "IWF", "MTUM", "QUAL", "TLT"))), 20.0),
            warm_one("跨资产晨报", macro.cross_asset_brief, 15.0),
            warm_one("市场总览", lambda: market.overview(universe_limit=3000)),
        )
        await asyncio.gather(
            warm_one("选股快照", lambda: eastmoney.screener_universe(14000), 75.0),
            warm_one("市场信号", signals.overview),
            warm_one("市场信号相关性", signals.correlation),
            warm_one("VIX 专题", volatility.overview),
            warm_one("宏观研究", macro.overview, 75.0),
            warm_one("金融稳定", stability.stability_overview, 75.0),
            warm_one("利率周期传导", macro.china_transmission, 60.0),
        )

    task = asyncio.create_task(warm())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await hub.close()
        await close_all()


app = FastAPI(
    title="Starmap US Equity Terminal",
    description="集行情、基本面、筛选、对比、组合与宏观于一体的美股投研终端",
    version="0.1.0",
    lifespan=lifespan,
)
app.add_middleware(GZipMiddleware, minimum_size=1200)

for module in (market, stocks, screener, compare, portfolio, macro, stability, funds, watchlist, signals, volatility):
    app.include_router(module.router)


@app.exception_handler(eastmoney.SymbolNotFound)
async def handle_symbol_not_found(request: Request, exc: eastmoney.SymbolNotFound) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": str(exc), "code": "symbol_not_found"})


@app.exception_handler(UpstreamError)
async def handle_upstream_error(request: Request, exc: UpstreamError) -> JSONResponse:
    logger.warning("upstream error on %s: %s", request.url.path, exc)
    return JSONResponse(
        status_code=502,
        content={"detail": "上游数据源暂时不可用，请稍后重试", "code": "upstream_error"},
    )


@app.exception_handler(ValueError)
async def handle_value_error(request: Request, exc: ValueError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc), "code": "bad_request"})


@app.middleware("http")
async def static_cache_policy(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/assets/vendor/"):
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif path.startswith("/assets/fonts/"):
        response.headers["Cache-Control"] = "public, max-age=2592000"
    elif path in {"/", "/app"} or path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-cache"
    return response


app.mount("/assets", StaticFiles(directory=WEB_DIR / "assets"), name="assets")


@app.get("/", include_in_schema=False)
async def landing() -> FileResponse:
    return FileResponse(WEB_DIR / "landing.html")


@app.get("/app", include_in_schema=False)
async def app_shell() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/api", include_in_schema=False)
async def api_index() -> dict:
    return {
        "service": "starmap-us-terminal",
        "commit": os.getenv("RENDER_GIT_COMMIT", "")[:7],
        "docs": "/docs",
        "health": "/api/health",
    }


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="星图 · 美股投研终端")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    uvicorn.run("server.app:app", host=args.host, port=args.port, log_level="info")
