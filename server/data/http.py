from __future__ import annotations

import asyncio
import json
import logging
import random
import ssl
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any

import certifi
import httpx

from server.config import BROWSER_UA

logger = logging.getLogger(__name__)
MAX_BACKOFF_SECONDS = 8.0
MAX_RETRY_AFTER_SECONDS = 30.0


def _build_ssl_context() -> ssl.SSLContext:
    """只加载 certifi 根证书。

    ssl.create_default_context() 在 Windows 上会枚举系统证书库，偶发阻塞
    数十秒；放到模块导入期构建一次，并在所有客户端间复用。
    """
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = True
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(certifi.where())
    return context


SSL_CONTEXT = _build_ssl_context()

# 每个上游独立连接池。共享连接池时，一个挂起的源会耗尽全部连接，
# 连带把健康源也拖成 PoolTimeout；隔离后故障影响范围限制在单源内。
PROFILES: dict[str, dict[str, float]] = {
    "default": {
        "timeout": 18.0,
        "connect": 6.0,
        "pool": 8.0,
        "max_connections": 32,
        "max_keepalive": 12,
        "retries": 1,
    },
    "tencent": {
        "timeout": 8.0,
        "connect": 5.0,
        "pool": 6.0,
        "max_connections": 10,
        "max_keepalive": 6,
        "retries": 1,
    },
    "eastmoney": {
        "timeout": 10.0,
        "connect": 5.0,
        "pool": 6.0,
        "max_connections": 20,
        "max_keepalive": 8,
        "retries": 1,
    },
    "yahoo": {
        "timeout": 10.0,
        "connect": 5.0,
        "pool": 6.0,
        "max_connections": 12,
        "max_keepalive": 6,
        "retries": 0,
    },
    "nasdaq": {
        "timeout": 3.2,
        "connect": 2.2,
        "pool": 3.0,
        "max_connections": 6,
        "max_keepalive": 4,
        "retries": 0,
    },
    "fred": {
        "timeout": 8.0,
        "connect": 5.0,
        "pool": 4.0,
        "max_connections": 8,
        "max_keepalive": 4,
        "retries": 0,
    },
    "china": {
        "timeout": 25.0,
        "connect": 10.0,
        "pool": 20.0,
        "max_connections": 8,
        "max_keepalive": 4,
        "retries": 0,
    },
}

_CONNECTION_ERRORS = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.RemoteProtocolError,
    httpx.ReadError,
    httpx.WriteError,
)


def _retry_after_seconds(value: str | None, now: datetime | None = None) -> float | None:
    if not value:
        return None
    try:
        seconds = float(value)
    except ValueError:
        try:
            parsed = parsedate_to_datetime(value)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            current = now or datetime.now(timezone.utc)
            seconds = (parsed - current).total_seconds()
        except (TypeError, ValueError, OverflowError):
            return None
    return min(MAX_RETRY_AFTER_SECONDS, max(0.0, seconds))


def _backoff_delay(attempt: int, retry_after: str | None = None) -> float:
    server_delay = _retry_after_seconds(retry_after)
    if server_delay is not None:
        return server_delay
    ceiling = min(MAX_BACKOFF_SECONDS, 0.35 * (2**attempt))
    return random.uniform(ceiling * 0.5, ceiling)


class UpstreamError(RuntimeError):
    pass


def _parse_jsonp(text: str) -> Any:
    start = text.find("(")
    end = text.rfind(")")
    if start == -1 or end <= start:
        raise UpstreamError("invalid JSONP response")
    return json.loads(text[start + 1 : end])


_BACKGROUND: set[asyncio.Task] = set()


async def _deferred_close(client: httpx.AsyncClient, delay: float = 12.0) -> None:
    await asyncio.sleep(delay)
    try:
        await client.aclose()
    except Exception:
        pass


class HttpClient:
    def __init__(self, name: str = "default") -> None:
        profile = PROFILES.get(name) or PROFILES["default"]
        self.name = name
        self._timeout = float(profile["timeout"])
        self._connect = float(profile["connect"])
        self._pool_timeout = float(profile["pool"])
        self._max_connections = int(profile["max_connections"])
        self._max_keepalive = int(profile["max_keepalive"])
        self._retries = int(profile["retries"])
        self._client: httpx.AsyncClient | None = None
        self._lock = asyncio.Lock()

    def _limits(self, *, max_connections: int | None = None) -> httpx.Limits:
        return httpx.Limits(
            max_connections=max_connections or self._max_connections,
            max_keepalive_connections=self._max_keepalive,
        )

    async def client(self) -> httpx.AsyncClient:
        if self._client is None:
            async with self._lock:
                if self._client is None:
                    self._client = httpx.AsyncClient(
                        timeout=httpx.Timeout(
                            self._timeout,
                            connect=self._connect,
                            pool=self._pool_timeout,
                        ),
                        follow_redirects=True,
                        limits=self._limits(),
                        headers={"User-Agent": BROWSER_UA},
                        verify=SSL_CONTEXT,
                    )
        return self._client

    async def _recycle(self) -> None:
        """丢弃当前连接池，下一次请求重新握手；旧池延迟关闭以免打断在途请求。"""
        async with self._lock:
            stale = self._client
            self._client = None
        if stale is not None:
            task = asyncio.create_task(_deferred_close(stale))
            _BACKGROUND.add(task)
            task.add_done_callback(_BACKGROUND.discard)

    async def close(self) -> None:
        client = self._client
        self._client = None
        if client is not None:
            try:
                await client.aclose()
            except Exception:
                pass

    async def _send(
        self,
        client: httpx.AsyncClient,
        url: str,
        *,
        params: dict[str, Any] | None,
        headers: dict[str, str] | None,
        timeout: float | None,
    ) -> bytes:
        response = await client.get(
            url,
            params=params,
            headers=headers,
            timeout=timeout or self._timeout,
        )
        if response.status_code >= 400:
            if response.status_code < 500 and response.status_code != 429:
                raise UpstreamError(f"upstream returned HTTP {response.status_code}")
            raise httpx.HTTPStatusError(
                f"HTTP {response.status_code}",
                request=response.request,
                response=response,
            )
        return response.content

    async def get_text(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        retries: int | None = None,
        timeout: float | None = None,
    ) -> str:
        content = await self.get_bytes(
            url, params=params, headers=headers, retries=retries, timeout=timeout
        )
        try:
            return content.decode("utf-8")
        except UnicodeDecodeError:
            # Eastmoney's push2 JSON is GBK-encoded despite the missing charset header.
            return content.decode("gb18030", errors="replace")

    async def get_bytes(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        retries: int | None = None,
        timeout: float | None = None,
    ) -> bytes:
        tries = self._retries if retries is None else retries
        last_error: Exception | None = None
        recycled = False
        for attempt in range(tries + 2):
            try:
                client = await self.client()
                return await self._send(
                    client, url, params=params, headers=headers, timeout=timeout
                )
            except UpstreamError as exc:
                # 普通 4xx 属于确定性错误，重试无意义。
                last_error = exc
                break
            except httpx.PoolTimeout as exc:
                # 该源连接池饱和：立即失败，重试只会放大等待。
                last_error = exc
                break
            except httpx.HTTPStatusError as exc:
                last_error = exc
                if attempt >= tries:
                    break
                await asyncio.sleep(
                    _backoff_delay(attempt, exc.response.headers.get("Retry-After"))
                )
            except httpx.HTTPError as exc:
                last_error = exc
                if isinstance(exc, _CONNECTION_ERRORS) and not recycled:
                    # SSL EOF / 连接重置通常来自复用的失效连接：重建连接池后立即重试。
                    recycled = True
                    await self._recycle()
                    continue
                if attempt >= tries:
                    break
                await asyncio.sleep(_backoff_delay(attempt))
        raise UpstreamError(
            f"request failed: {url} ({type(last_error).__name__}: {last_error})"
        )

    async def get_prefix(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        limit: int = 16384,
        timeout: float | None = None,
    ) -> bytes:
        """Read only the first `limit` bytes; upstreams like EDGAR ignore Range on large files."""
        client = await self.client()
        async with client.stream(
            "GET", url, params=params, headers=headers, timeout=timeout or self._timeout
        ) as response:
            if response.status_code >= 400:
                raise UpstreamError(f"upstream returned HTTP {response.status_code}")
            chunks: list[bytes] = []
            size = 0
            async for chunk in response.aiter_bytes():
                chunks.append(chunk)
                size += len(chunk)
                if size >= limit:
                    break
        return b"".join(chunks)[:limit]

    async def get_json(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        jsonp: bool = False,
        retries: int | None = None,
        timeout: float | None = None,
        optional: bool = False,
    ) -> Any:
        try:
            text = await self.get_text(
                url,
                params=params,
                headers=headers,
                retries=retries,
                timeout=timeout,
            )
        except UpstreamError:
            if optional:
                return None
            raise
        try:
            return _parse_jsonp(text) if jsonp else json.loads(text)
        except (json.JSONDecodeError, ValueError) as exc:
            if optional:
                return None
            raise UpstreamError(f"invalid JSON from {url}") from exc


_CLIENTS: dict[str, HttpClient] = {}


def client_for(name: str = "default") -> HttpClient:
    client = _CLIENTS.get(name)
    if client is None:
        client = HttpClient(name)
        _CLIENTS[name] = client
    return client


async def close_all() -> None:
    await asyncio.gather(
        *(client.close() for client in _CLIENTS.values()), return_exceptions=True
    )


http = client_for("default")
