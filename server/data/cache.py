from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Awaitable, Callable, NamedTuple, TypeVar
from weakref import WeakValueDictionary

logger = logging.getLogger(__name__)
T = TypeVar("T")


def _safe_name(key: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_.-]+", "_", key).strip("_")[:72] or "cache"
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]
    return f"{slug}_{digest}.json"


class _Entry(NamedTuple):
    saved_at: float
    expires: float
    retain_until: float
    value: Any


class JsonCache:
    """Bounded TTL/LRU cache with JSON persistence and stale-on-error."""

    def __init__(self, directory: Path, enabled: bool | None = None, *, max_entries: int = 512) -> None:
        if max_entries < 1:
            raise ValueError("max_entries must be positive")
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)
        self.enabled = (
            os.getenv("US_CACHE_DISABLE", "").lower() not in {"1", "true", "yes"}
            if enabled is None
            else enabled
        )
        self._max_entries = max_entries
        self._memory: OrderedDict[str, _Entry] = OrderedDict()
        self._next_sweep = 0.0
        # Both holders and waiters keep a strong reference until they exit.
        self._locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self._refreshing: set[str] = set()
        self._tasks: set[asyncio.Task] = set()

    def _path(self, key: str) -> Path:
        return self.directory / _safe_name(key)

    def _remember(self, key: str, value: Any, saved_at: float, ttl: float, max_stale: float = 0) -> _Entry:
        now = time.time()
        if now >= self._next_sweep:
            self._next_sweep = now + 60
            for name in [k for k, entry in self._memory.items() if entry.retain_until <= now]:
                del self._memory[name]
        expires = saved_at + ttl
        entry = _Entry(saved_at, expires, expires + max_stale, value)
        self._memory[key] = entry
        self._memory.move_to_end(key)
        if len(self._memory) > self._max_entries:
            self._memory.popitem(last=False)
        return entry

    def _entry(self, key: str, max_stale: float = 0) -> _Entry | None:
        entry = self._memory.get(key)
        if entry and entry.expires + max_stale > time.time():
            self._memory.move_to_end(key)
            return entry
        return None

    def peek(self, key: str) -> tuple[bool, Any]:
        entry = self._entry(key)
        return (True, entry.value) if entry else (False, None)

    def read_stale(self, key: str) -> Any:
        """Read the last persisted value regardless of TTL; used by degraded modes."""
        if not self.enabled:
            return None
        _, value = self._read_disk(key)
        return value

    def metadata(self, key: str, ttl: float) -> dict[str, Any]:
        """Return lightweight cache state without changing cache behavior."""
        entry = self._memory.get(key)
        fetched_at = entry.saved_at if entry else None
        if fetched_at is None and self.enabled:
            fetched_at, _ = self._read_disk(key)
        return {
            "fetched_at": fetched_at,
            "stale": bool(fetched_at is not None and fetched_at + ttl <= time.time()),
            "refreshing": key in self._refreshing,
        }

    async def get(
        self,
        key: str,
        ttl: float,
        factory: Callable[[], Awaitable[T]],
        *,
        persist: bool = True,
        allow_stale: bool = True,
    ) -> T:
        return await self._get(key, ttl, factory, persist, allow_stale, max_stale=0)

    async def get_swr(
        self,
        key: str,
        ttl: float,
        factory: Callable[[], Awaitable[T]],
        *,
        persist: bool = True,
        max_stale: float = 6 * 3600,
    ) -> T:
        """Serve data up to max_stale seconds after expiry while refreshing it."""
        return await self._get(key, ttl, factory, persist, True, max_stale)

    async def _get(
        self,
        key: str,
        ttl: float,
        factory: Callable[[], Awaitable[T]],
        persist: bool,
        allow_stale: bool,
        max_stale: float,
    ) -> T:
        if not self.enabled:
            return await factory()

        entry = self._entry(key, max_stale)
        if entry is None:
            lock = self._locks.setdefault(key, asyncio.Lock())
            async with lock:
                # A waiter can reuse a stale disk entry restored by the previous caller.
                entry = self._entry(key, max_stale)
                stale: Any = None
                if entry is None and persist:
                    saved_at, stale = await asyncio.to_thread(self._read_disk, key)
                    if (
                        saved_at is not None
                        and stale is not None
                        and saved_at + ttl + max_stale > time.time()
                    ):
                        entry = self._remember(key, stale, saved_at, ttl, max_stale)
                if entry is None:
                    try:
                        value = await factory()
                    except Exception:
                        if allow_stale and stale is not None:
                            logger.warning("upstream failed for %s; serving stale cache", key, exc_info=True)
                            return stale
                        raise
                    await self._save(key, value, ttl, persist, max_stale)
                    return value

        if max_stale and entry.expires <= time.time():
            self._schedule_refresh(key, ttl, factory, persist, max_stale)
        return entry.value

    async def _save(self, key: str, value: Any, ttl: float, persist: bool, max_stale: float) -> None:
        saved_at = time.time()
        self._remember(key, value, saved_at, ttl, max_stale)
        if persist:
            await asyncio.to_thread(self._write_disk, key, value, saved_at)

    def _schedule_refresh(
        self,
        key: str,
        ttl: float,
        factory: Callable[[], Awaitable[T]],
        persist: bool,
        max_stale: float,
    ) -> None:
        if key in self._refreshing:
            return
        self._refreshing.add(key)
        task = asyncio.create_task(self._refresh(key, ttl, factory, persist, max_stale))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _refresh(
        self,
        key: str,
        ttl: float,
        factory: Callable[[], Awaitable[T]],
        persist: bool,
        max_stale: float,
    ) -> None:
        try:
            lock = self._locks.setdefault(key, asyncio.Lock())
            async with lock:
                if not self._entry(key):
                    value = await factory()
                    await self._save(key, value, ttl, persist, max_stale)
        except Exception:
            logger.warning("background refresh failed for %s; keeping stale cache", key, exc_info=True)
        finally:
            self._refreshing.discard(key)

    def _read_disk(self, key: str) -> tuple[float | None, Any]:
        path = self._path(key)
        try:
            with path.open("r", encoding="utf-8") as fh:
                payload = json.load(fh)
            return float(payload.get("t", 0)), payload.get("v")
        except (OSError, ValueError, TypeError):
            return None, None

    def _write_disk(self, key: str, value: Any, saved_at: float) -> None:
        path = self._path(key)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        payload = {"t": saved_at, "v": value}
        try:
            with tmp.open("w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, path)
        except (OSError, TypeError, ValueError):
            logger.warning("failed to persist cache entry %s", key, exc_info=True)
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    def invalidate(self, key: str) -> None:
        self._memory.pop(key, None)
        try:
            self._path(key).unlink(missing_ok=True)
        except OSError:
            pass

    def clear(self) -> None:
        self._memory.clear()
        for path in self.directory.glob("*.json"):
            try:
                path.unlink()
            except OSError:
                pass


_SHARED_CACHES: dict[Path, JsonCache] = {}


def shared_cache(directory: Path, *, max_entries: int = 1024) -> JsonCache:
    """Return a process-wide JsonCache per directory so modules share memory & locks."""
    resolved = directory.resolve()
    instance = _SHARED_CACHES.get(resolved)
    if instance is None:
        instance = JsonCache(resolved, max_entries=max_entries)
        _SHARED_CACHES[resolved] = instance
    return instance
