from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from server.config import BROWSER_UA, CACHE_DIR
from server.data.cache import JsonCache
from server.data.http import UpstreamError, http

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
BASE = "https://cdn.cboe.com/api/global/us_indices/daily_prices"
FILES = {
    "VIX": "VIX_History.csv",
    "VIX9D": "VIX9D_History.csv",
    "VIX3M": "VIX3M_History.csv",
    "VIX6M": "VIX6M_History.csv",
    "VIX1Y": "VIX1Y_History.csv",
    "VVIX": "VVIX_History.csv",
}


async def history(name: str, days: int = 1300) -> list[dict[str, Any]]:
    """Official CBOE daily index history. CSV is cached once per series."""
    series = str(name).upper()
    filename = FILES.get(series)
    if not filename:
        raise ValueError(f"unsupported CBOE series {name}")

    async def factory() -> list[dict[str, Any]]:
        text = await http.get_text(
            f"{BASE}/{filename}",
            headers={"User-Agent": BROWSER_UA, "Referer": "https://www.cboe.com/"},
            timeout=20,
        )
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if len(lines) < 2 or not lines[0].upper().startswith("DATE"):
            raise UpstreamError(f"invalid CBOE csv for {series}")
        bars = []
        for line in lines[1:]:
            parts = line.split(",")
            if len(parts) < 2:
                continue
            try:
                day = datetime.strptime(parts[0].strip(), "%m/%d/%Y").date().isoformat()
            except ValueError:
                continue
            try:
                values = [float(item) for item in parts[1:] if item.strip()]
            except ValueError:
                continue
            if len(values) >= 4:
                bar = {
                    "t": day,
                    "o": values[0],
                    "h": values[1],
                    "l": values[2],
                    "c": values[3],
                }
            else:
                bar = {"t": day, "c": values[-1] if values else None}
            if bar["c"] is None or bar["c"] <= 0:
                continue
            bars.append(bar)
        if not bars:
            raise UpstreamError(f"CBOE series {series} is empty")
        bars.sort(key=lambda item: item["t"])
        return bars

    rows = await cache.get(f"cboe:v1:{series}", 3600, factory, persist=True)
    return rows[-max(30, int(days)):] if days else rows
