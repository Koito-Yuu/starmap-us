from __future__ import annotations

import asyncio
import logging
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from queue import LifoQueue
from threading import Lock
from typing import Any

logger = logging.getLogger(__name__)


class BarStore:
    """SQLite WAL store for daily OHLCV bars.

    Point/range reads by (symbol, date) are the hot path, so SQLite is a better
    fit than per-key JSON files: pooled readers, WAL, and indexed range scans.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._ready = False
        self._init_lock = Lock()
        self._write_lock = asyncio.Lock()
        # Each slot is exclusively leased by one worker, even across to_thread calls.
        self._readers: LifoQueue[sqlite3.Connection | None] = LifoQueue(maxsize=4)
        for _ in range(self._readers.maxsize):
            self._readers.put(None)

    def _connect(self, *, init: bool = False, reader: bool = False) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path), timeout=20, check_same_thread=not reader)
        try:
            if init:
                conn.execute("PRAGMA journal_mode=WAL")
            if reader:
                conn.execute("PRAGMA query_only=ON")
            else:
                conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("PRAGMA temp_store=MEMORY")
            return conn
        except sqlite3.Error:
            conn.close()
            raise

    def _ensure_sync(self) -> None:
        if self._ready:
            return
        with self._init_lock:
            if not self._ready:
                self._create_schema()
                self._ready = True

    def _create_schema(self) -> None:
        with closing(self._connect(init=True)) as conn, conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS daily_bars (
                    symbol TEXT NOT NULL,
                    date TEXT NOT NULL,
                    open REAL,
                    high REAL,
                    low REAL,
                    close REAL,
                    volume REAL,
                    adj_close REAL,
                    source TEXT,
                    PRIMARY KEY (symbol, date)
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS bar_meta (
                    symbol TEXT PRIMARY KEY,
                    source TEXT,
                    first_date TEXT,
                    last_date TEXT,
                    bar_count INTEGER,
                    fetched_at REAL,
                    requested INTEGER DEFAULT 0,
                    basis TEXT
                )
                """
            )
            columns = {
                row[1] for row in conn.execute("PRAGMA table_info(bar_meta)").fetchall()
            }
            if "requested" not in columns:
                conn.execute(
                    "ALTER TABLE bar_meta ADD COLUMN requested INTEGER DEFAULT 0"
                )
            if "basis" not in columns:
                conn.execute("ALTER TABLE bar_meta ADD COLUMN basis TEXT")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_daily_bars_symbol_date "
                "ON daily_bars (symbol, date)"
            )

    @contextmanager
    def _reader(self) -> Iterator[sqlite3.Connection]:
        self._ensure_sync()
        conn = self._readers.get()
        try:
            if conn is None:
                conn = self._connect(reader=True)
            with conn:
                yield conn
        except sqlite3.Error:
            if conn is not None:
                conn.close()
                conn = None
            raise
        finally:
            self._readers.task_done()
            self._readers.put(conn)

    def close(self) -> None:
        """Wait for outstanding leases, then release the WAL and database handles."""
        with self._init_lock:
            readers = [self._readers.get() for _ in range(self._readers.maxsize)]
            try:
                for conn in readers:
                    if conn is not None:
                        conn.close()
            finally:
                self._ready = False
                for _ in readers:
                    self._readers.task_done()
                    self._readers.put(None)

    def _read_sync(
        self, symbol: str, limit: int | None, start: str | None
    ) -> list[dict[str, Any]]:
        with self._reader() as conn:
            if start:
                rows = conn.execute(
                    "SELECT date,open,high,low,close,volume,adj_close FROM daily_bars "
                    "WHERE symbol = ? AND date >= ? ORDER BY date ASC",
                    (symbol, start),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT date,open,high,low,close,volume,adj_close FROM daily_bars "
                    "WHERE symbol = ? ORDER BY date DESC LIMIT ?",
                    (symbol, int(limit or 5000)),
                ).fetchall()
        if not start:
            rows.reverse()
        return _rows_to_bars(rows)

    def _snapshot_sync(
        self, symbol: str, limit: int | None
    ) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        """Read bars and metadata from a single WAL snapshot."""
        with self._reader() as conn:
            conn.execute("BEGIN")
            rows = conn.execute(
                "SELECT date,open,high,low,close,volume,adj_close FROM daily_bars "
                "WHERE symbol = ? ORDER BY date DESC LIMIT ?",
                (symbol, int(limit or 5000)),
            ).fetchall()
            meta_row = conn.execute(
                "SELECT source,first_date,last_date,bar_count,fetched_at,requested,basis "
                "FROM bar_meta WHERE symbol = ?",
                (symbol,),
            ).fetchone()
        rows.reverse()
        meta = (
            {
                "source": meta_row[0],
                "first_date": meta_row[1],
                "last_date": meta_row[2],
                "bar_count": meta_row[3],
                "fetched_at": meta_row[4],
                "requested": meta_row[5],
                "basis": meta_row[6],
            }
            if meta_row
            else None
        )
        return _rows_to_bars(rows), meta

    async def snapshot(
        self, symbol: str, *, limit: int | None = None
    ) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        try:
            return await asyncio.to_thread(self._snapshot_sync, symbol.upper(), limit)
        except sqlite3.Error:
            logger.warning("bar store snapshot failed for %s", symbol, exc_info=True)
            return [], None

    async def read(
        self, symbol: str, *, limit: int | None = None, start: str | None = None
    ) -> list[dict[str, Any]]:
        try:
            return await asyncio.to_thread(self._read_sync, symbol.upper(), limit, start)
        except sqlite3.Error:
            logger.warning("bar store read failed for %s", symbol, exc_info=True)
            return []

    def _meta_sync(self, symbol: str) -> dict[str, Any] | None:
        with self._reader() as conn:
            row = conn.execute(
                "SELECT source,first_date,last_date,bar_count,fetched_at,requested,basis "
                "FROM bar_meta WHERE symbol = ?",
                (symbol,),
            ).fetchone()
        if not row:
            return None
        return {
            "source": row[0],
            "first_date": row[1],
            "last_date": row[2],
            "bar_count": row[3],
            "fetched_at": row[4],
            "requested": row[5],
            "basis": row[6],
        }

    async def meta(self, symbol: str) -> dict[str, Any] | None:
        try:
            return await asyncio.to_thread(self._meta_sync, symbol.upper())
        except sqlite3.Error:
            logger.warning("bar store meta failed for %s", symbol, exc_info=True)
            return None

    def _write_sync(
        self,
        symbol: str,
        bars: list[dict[str, Any]],
        source: str,
        requested: int = 0,
    ) -> dict[str, Any] | None:
        self._ensure_sync()
        clean = []
        for bar in bars:
            day = str(bar.get("t") or "")[:10]
            close = bar.get("c")
            if not day or close is None:
                continue
            try:
                close_value = float(close)
            except (TypeError, ValueError):
                continue
            clean.append(
                (
                    symbol,
                    day,
                    _maybe_float(bar.get("o")),
                    _maybe_float(bar.get("h")),
                    _maybe_float(bar.get("l")),
                    close_value,
                    _maybe_float(bar.get("v")),
                    _maybe_float(bar.get("a")),
                    source,
                )
            )
        if not clean:
            return None
        if source == "eastmoney":
            basis = "forward_adjusted"
        else:
            basis = "adjusted" if any(bar.get("a") is not None for bar in bars) else "raw"
        clean.sort(key=lambda row: row[1])
        with closing(self._connect()) as conn, conn:
            conn.executemany(
                "INSERT INTO daily_bars "
                "(symbol,date,open,high,low,close,volume,adj_close,source) "
                "VALUES (?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(symbol,date) DO UPDATE SET "
                "open=excluded.open, high=excluded.high, low=excluded.low, "
                "close=excluded.close, volume=excluded.volume, "
                "adj_close=excluded.adj_close, source=excluded.source",
                clean,
            )
            agg = conn.execute(
                "SELECT MIN(date), MAX(date), COUNT(*) FROM daily_bars WHERE symbol = ?",
                (symbol,),
            ).fetchone()
            first_date = agg[0] or clean[0][1]
            last_date = agg[1] or clean[-1][1]
            stored = agg[2] or len(clean)
            conn.execute(
                "INSERT INTO bar_meta "
                "(symbol,source,first_date,last_date,bar_count,fetched_at,requested,basis) "
                "VALUES (?,?,?,?,?,?,?,?) "
                "ON CONFLICT(symbol) DO UPDATE SET "
                "source=excluded.source, first_date=excluded.first_date, "
                "last_date=excluded.last_date, bar_count=excluded.bar_count, "
                "fetched_at=excluded.fetched_at, "
                "requested=MAX(COALESCE(bar_meta.requested,0), excluded.requested), "
                "basis=excluded.basis",
                (
                    symbol,
                    source,
                    first_date,
                    last_date,
                    int(stored),
                    time.time(),
                    int(requested),
                    basis,
                ),
            )
        return {"source": source, "first_date": first_date, "last_date": last_date}

    async def write(
        self,
        symbol: str,
        bars: list[dict[str, Any]],
        source: str,
        requested: int = 0,
    ) -> dict[str, Any] | None:
        async with self._write_lock:
            try:
                return await asyncio.to_thread(
                    self._write_sync, symbol.upper(), bars, source, requested
                )
            except sqlite3.Error:
                logger.warning("bar store write failed for %s", symbol, exc_info=True)
                return None


def _rows_to_bars(rows: list[tuple[Any, ...]]) -> list[dict[str, Any]]:
    bars = []
    for day, open_, high, low, close, volume, adj_close in rows:
        bar: dict[str, Any] = {
            "t": day,
            "o": open_,
            "h": high,
            "l": low,
            "c": close,
            "v": volume,
        }
        if adj_close is not None:
            bar["a"] = adj_close
        bars.append(bar)
    return bars


def _maybe_float(value: Any) -> float | None:
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None
