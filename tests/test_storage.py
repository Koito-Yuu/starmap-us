import asyncio
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import httpx

from server.app import app
from server.data.barstore import BarStore
from server.data.cache import JsonCache


class JsonCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.cache = JsonCache(self.path, enabled=True, max_entries=2)

    async def test_recent_reads_survive_eviction_and_disk_metadata_survives_restart(self):
        factory = AsyncMock(side_effect=[1, 2, 3])
        await self.cache.get("a", 600, factory)
        await self.cache.get("b", 600, factory)
        saved_at = self.cache.metadata("b", 600)["fetched_at"]
        self.assertEqual(await self.cache.get("a", 600, factory), 1)
        await self.cache.get("c", 600, factory)
        self.assertEqual(list(self.cache._memory), ["a", "c"])
        self.assertEqual(self.cache.metadata("b", 600)["fetched_at"], saved_at)
        other = JsonCache(self.path, enabled=True)
        self.assertEqual(await other.get_swr("b", 600, factory), 2)
        self.assertFalse(other.metadata("b", 600)["refreshing"])
        self.assertEqual(factory.await_count, 3)
        self.cache.invalidate("b")
        self.assertIsNone(self.cache.metadata("b", 600)["fetched_at"])
        self.cache.clear()
        self.assertIsNone(self.cache.metadata("a", 600)["fetched_at"])

    async def test_sweep_keeps_swr_window_and_deduplicates_refresh(self):
        factory = AsyncMock(side_effect=[1, 2, 3, 4])
        cache = JsonCache(self.path, enabled=True, max_entries=8)
        with patch("server.data.cache.time") as clock:
            clock.time.return_value = 100
            await cache.get("short", 5, factory, persist=False)
            await cache.get_swr("swr", 10, factory, persist=False, max_stale=90)
            clock.time.return_value = 170
            await cache.get("other", 60, factory, persist=False)
            self.assertNotIn("short", cache._memory)
            self.assertFalse(cache.peek("swr")[0])
            for _ in range(3):
                self.assertEqual(await cache.get_swr("swr", 10, factory, persist=False, max_stale=90), 2)
            self.assertTrue(cache.metadata("swr", 10)["refreshing"])
            await asyncio.gather(*cache._tasks)
            self.assertEqual(cache.peek("swr"), (True, 4))
            self.assertEqual(factory.await_count, 4)
            self.assertFalse(cache.metadata("swr", 10)["refreshing"])

    async def test_eviction_never_replaces_a_lock_with_waiters(self):
        ready = asyncio.Event()
        release = asyncio.Event()

        async def slow():
            ready.set()
            await release.wait()
            return 42

        factory = AsyncMock(side_effect=slow)
        first = asyncio.create_task(self.cache.get("hot", 60, factory, persist=False))
        await ready.wait()
        second = asyncio.create_task(self.cache.get("hot", 60, factory, persist=False))
        await asyncio.sleep(0)
        for index in range(50):
            await self.cache.get(str(index), 60, AsyncMock(return_value=index), persist=False)
        self.assertEqual(list(self.cache._locks), ["hot"])
        release.set()
        self.assertEqual(await asyncio.gather(first, second), [42, 42])
        factory.assert_awaited_once()
        self.assertFalse(self.cache._locks)

    async def test_cold_swr_waiters_share_disk_read_and_background_refresh(self):
        with patch("server.data.cache.time") as clock:
            clock.time.return_value = 100
            await self.cache.get("key", 60, AsyncMock(return_value=1))
            clock.time.return_value = 165
            cache = JsonCache(self.path, enabled=True)
            refresh = AsyncMock(return_value=2)
            with patch.object(cache, "_read_disk", wraps=cache._read_disk) as read:
                values = await asyncio.gather(
                    *(cache.get_swr("key", 60, refresh, max_stale=10) for _ in range(12))
                )
                await asyncio.gather(*cache._tasks)
            self.assertEqual(values, [1] * 12)
            read.assert_called_once_with("key")
            refresh.assert_awaited_once()
            self.assertEqual(cache.peek("key"), (True, 2))

    async def test_evicted_stale_value_is_still_available_on_error(self):
        await self.cache.get("old", 0, AsyncMock(return_value=9))
        for key in ("b", "c"):
            await self.cache.get(key, 60, AsyncMock(return_value=1), persist=False)
        failed = AsyncMock(side_effect=ValueError("offline"))
        with self.assertLogs("server.data.cache", level="WARNING"):
            self.assertEqual(await self.cache.get("old", 0, failed), 9)
        with self.assertRaises(ValueError):
            await self.cache.get("old", 0, failed, allow_stale=False)


class BarStoreTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = BarStore(Path(directory.name) / "bars.db")
        self.addCleanup(self.store.close)

    async def test_read_methods_reuse_one_connection_and_see_new_commits(self):
        store = self.store
        await store.write("spy", [{"t": "2025-01-02", "c": 10}], "first")
        with patch.object(store, "_connect", wraps=store._connect) as connect:
            self.assertEqual((await store.read("SPY"))[0]["c"], 10)
            self.assertEqual((await store.meta("spy"))["source"], "first")
            self.assertEqual((await store.snapshot("spy"))[1]["bar_count"], 1)
            connect.assert_called_once_with(reader=True)
        await store.write("SPY", [{"t": "2025-01-03", "c": 11}], "second")
        bars, meta = await store.snapshot("spy", limit=1)
        self.assertEqual(bars, await store.read("spy", start="2025-01-03"))
        self.assertEqual((bars[0]["c"], meta["source"], meta["bar_count"]), (11, "second", 2))
        store.close()
        self.assertEqual(len(await store.read("spy")), 2)

    async def test_concurrent_initialization_and_readers_are_bounded(self):
        store = self.store
        with patch.object(store, "_connect", wraps=store._connect) as connect:
            result = await asyncio.gather(*(store.snapshot("new") for _ in range(40)))
            self.assertEqual(result, [([], None)] * 40)
            self.assertEqual(sum(bool(c.kwargs.get("init")) for c in connect.call_args_list), 1)
            self.assertLessEqual(sum(bool(c.kwargs.get("reader")) for c in connect.call_args_list), 4)

    async def test_writer_between_snapshot_queries_cannot_mix_versions(self):
        store = self.store
        await store.write("SPY", [{"t": "2025-01-02", "c": 10}], "before")

        def write_between_queries(sql):
            if "FROM bar_meta" in sql:
                store._write_sync("SPY", [{"t": "2025-01-02", "c": 20}], "after")

        with store._reader() as conn:
            conn.set_trace_callback(write_between_queries)
        bars, meta = await store.snapshot("SPY")
        with store._reader() as conn:
            conn.set_trace_callback(None)
        self.assertEqual((bars[0]["c"], meta["source"]), (10, "before"))
        bars, meta = await store.snapshot("SPY")
        self.assertEqual((bars[0]["c"], meta["source"]), (20, "after"))

    async def test_failed_query_discards_reader_and_returns_slot(self):
        with self.assertRaises(sqlite3.OperationalError):
            with self.store._reader() as conn:
                conn.execute("DELETE FROM daily_bars")
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")
        self.assertEqual(await self.store.read("SPY"), [])


class AppShellTests(unittest.IsolatedAsyncioTestCase):
    async def test_cache_headers_and_script_order(self):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            for path in ("/", "/app?mode=dark", "/assets/js/main.js", "/assets/css/app.css"):
                response = await client.get(path)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["cache-control"], "no-cache")
            html = (await client.get("/app")).text
            self.assertLess(
                html.index('<script defer src="assets/vendor/echarts.min.js"'),
                html.index('<script type="module" src="assets/js/main.js"'),
            )
            vendor = await client.get("/assets/vendor/echarts.min.js")
            self.assertIn("immutable", vendor.headers["cache-control"])
            self.assertEqual(vendor.headers["content-encoding"], "gzip")
