from __future__ import annotations

import asyncio
import difflib
import logging
import re
from datetime import date, datetime
from typing import Any
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

from lxml import html as lxml_html

from server.config import BROWSER_UA, CACHE_DIR
from server.data.cache import JsonCache
from server.data.http import http

logger = logging.getLogger(__name__)
cache = JsonCache(CACHE_DIR)
ET = ZoneInfo("America/New_York")
BASE = "https://www.federalreserve.gov"
CALENDAR_URL = f"{BASE}/monetarypolicy/fomccalendars.htm"
HEADERS = {
    "User-Agent": BROWSER_UA,
    "Accept": "text/html,application/xhtml+xml",
    "Referer": f"{BASE}/monetarypolicy/fomccalendars.htm",
}
MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4,
    "may": 5, "june": 6, "july": 7, "august": 8,
    "september": 9, "october": 10, "november": 11, "december": 12,
}

# 透明、可审计的央行声明鹰/鸽词典（不作黑箱情绪预测，仅统计原文精确匹配词频）。
HAWKISH_PHRASES = (
    "remains elevated",
    "somewhat elevated",
    "elevated",
    "upside risks",
    "solid pace",
    "robust",
    "tight",
    "vigilant",
    "highly attentive",
    "restrictive",
    "additional firming",
    "further tightening",
    "raise the target range",
    "strongly committed",
    "persistent",
    "stalled",
)
DOVISH_PHRASES = (
    "lower the target range",
    "downside risks",
    "moderated",
    "eased",
    "slowed",
    "cooling",
    "softening",
    "recalibration",
    "modest further progress",
    "further progress",
    "roughly in balance",
    "better balance",
    "less tight",
    "moved closer",
    "support maximum employment",
)

POLICY_DIMENSIONS = (
    (
        "growth",
        "经济增长与活动",
        ("economic activity", "indicators suggest", "pace", "expansion", "spending", "output"),
    ),
    (
        "labor",
        "劳动力市场",
        ("job gains", "unemployment", "labor market", "employment"),
    ),
    (
        "inflation",
        "通胀进展与目标",
        ("inflation", "2 percent objective", "price stability", "disinflation"),
    ),
    (
        "risks",
        "双重使命风险平衡",
        ("risks to achieving", "roughly in balance", "better balance", "uncertainty", "attentive to the risks", "judges that the risks"),
    ),
    (
        "guidance",
        "利率决议与前瞻指引",
        ("target range for the federal funds rate", "in considering", "additional adjustments", "extent and timing", "reducing its holdings", "balance sheet"),
    ),
)

FRACTIONS = {
    "1/4": 0.25,
    "1/2": 0.50,
    "3/4": 0.75,
    "one-quarter": 0.25,
    "one-half": 0.50,
    "three-quarters": 0.75,
}


def _text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _date(value: str) -> date | None:
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def _href(value: str) -> str:
    return urljoin(BASE, value) if value else ""


def _link(row, pattern: str) -> str | None:
    for anchor in row.xpath(".//a[@href]"):
        href = str(anchor.get("href") or "")
        if re.search(pattern, href):
            return _href(href)
    return None


def _parse_rate_num(token: str) -> float | None:
    cleaned = token.strip().replace("–", "-").replace("—", "-")
    m = re.match(r"^(\d+)(?:-(1/4|1/2|3/4))?$", cleaned)
    if m:
        whole = float(m.group(1))
        frac = FRACTIONS.get(m.group(2), 0.0) if m.group(2) else 0.0
        return round(whole + frac, 2)
    try:
        return round(float(cleaned), 2)
    except ValueError:
        return None


def _extract_action(decision_text: str) -> dict[str, Any]:
    """从官方决议句提取目标利率区间与加/降/维持动作。"""
    low = decision_text.lower()
    action = "维持不变"
    action_kind = "hold"
    delta_bp: int | None = 0 if "maintain" in low else None
    if "lower the target range" in low:
        action, action_kind = "降息", "cut"
    elif "raise the target range" in low:
        action, action_kind = "加息", "hike"
    elif "maintain the target range" not in low:
        action, action_kind = "未识别", "unknown"

    if action_kind in ("cut", "hike"):
        sign = -1 if action_kind == "cut" else 1
        step_match = re.search(
            r"by\s+(1/4|1/2|3/4|one-quarter|one-half|three-quarters|\d+(?:\.\d+)?)\s+percentage\s+point",
            low,
        )
        if step_match:
            raw = step_match.group(1)
            pct = FRACTIONS.get(raw)
            if pct is None:
                try:
                    pct = float(raw)
                except ValueError:
                    pct = None
            if pct is not None:
                delta_bp = int(round(sign * pct * 100))

    range_match = re.search(
        r"to\s+([0-9]+(?:-[13]/[24]|\.\d+)?)\s+to\s+([0-9]+(?:-[13]/[24]|\.\d+)?)\s+percent",
        low,
    )
    if not range_match:
        range_match = re.search(
            r"at\s+([0-9]+(?:-[13]/[24]|\.\d+)?)\s+to\s+([0-9]+(?:-[13]/[24]|\.\d+)?)\s+percent",
            low,
        )
    target_range = None
    if range_match:
        lo = _parse_rate_num(range_match.group(1))
        hi = _parse_rate_num(range_match.group(2))
        if lo is not None and hi is not None:
            target_range = f"{lo:.2f}%–{hi:.2f}%"
    return {
        "action": action,
        "action_kind": action_kind,
        "delta_bp": delta_bp,
        "target_range": target_range,
    }


def _sentences(text: str) -> list[str]:
    clean = _text(text)
    if not clean:
        return []
    # Split on sentence-ending punctuation followed by whitespace and uppercase letter.
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z])", clean)
    return [p.strip() for p in parts if p.strip()]


def _lexical_tone(text: str) -> dict[str, Any]:
    """统计官方声明正文中的鹰/鸽标准词频，输出全部命中词供审计。"""
    low = _text(text).lower()
    hawk_hits: list[str] = []
    dove_hits: list[str] = []
    # Prefer longer multi-word phrases first so sub-phrases are not double-counted.
    masked = low
    for phrase in sorted(HAWKISH_PHRASES, key=len, reverse=True):
        count = len(re.findall(r"\b" + re.escape(phrase) + r"\b", masked))
        if count:
            hawk_hits.extend([phrase] * count)
            masked = re.sub(r"\b" + re.escape(phrase) + r"\b", " ", masked)
    masked_d = low
    for phrase in sorted(DOVISH_PHRASES, key=len, reverse=True):
        count = len(re.findall(r"\b" + re.escape(phrase) + r"\b", masked_d))
        if count:
            dove_hits.extend([phrase] * count)
            masked_d = re.sub(r"\b" + re.escape(phrase) + r"\b", " ", masked_d)
    net = len(hawk_hits) - len(dove_hits)
    label = "偏鹰" if net >= 2 else ("偏鸽" if net <= -2 else "中性平衡")
    return {
        "hawkish_count": len(hawk_hits),
        "dovish_count": len(dove_hits),
        "net_score": net,
        "label": label,
        "hawkish_hits": sorted(set(hawk_hits)),
        "dovish_hits": sorted(set(dove_hits)),
    }


def _policy_dimensions(
    curr_text: str, prev_text: str | None
) -> list[dict[str, Any]]:
    curr_sents = _sentences(curr_text)
    prev_sents = _sentences(prev_text or "")

    def _pick(sents: list[str], keywords: tuple[str, ...]) -> str | None:
        matched = [s for s in sents if any(kw in s.lower() for kw in keywords)]
        return " ".join(matched[:2]) if matched else None

    def _norm(s: str | None) -> str:
        return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()

    rows = []
    for dim_id, label, keywords in POLICY_DIMENSIONS:
        cur = _pick(curr_sents, keywords)
        prv = _pick(prev_sents, keywords) if prev_sents else None
        changed = bool(cur and prv and _norm(cur) != _norm(prv))
        rows.append(
            {
                "id": dim_id,
                "label": label,
                "current": cur,
                "previous": prv,
                "changed": changed,
            }
        )
    return rows


def _statement_diff(prev_text: str, curr_text: str) -> dict[str, Any]:
    """Word-level redline diff between consecutive official FOMC statements."""
    prev_tokens = _text(prev_text).split()
    curr_tokens = _text(curr_text).split()
    matcher = difflib.SequenceMatcher(None, prev_tokens, curr_tokens, autojunk=False)
    spans: list[dict[str, str]] = []
    added_words = 0
    removed_words = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            spans.append({"op": "equal", "text": " ".join(curr_tokens[j1:j2])})
        elif tag == "insert":
            chunk = " ".join(curr_tokens[j1:j2])
            added_words += j2 - j1
            spans.append({"op": "insert", "text": chunk})
        elif tag == "delete":
            chunk = " ".join(prev_tokens[i1:i2])
            removed_words += i2 - i1
            spans.append({"op": "delete", "text": chunk})
        elif tag == "replace":
            del_chunk = " ".join(prev_tokens[i1:i2])
            add_chunk = " ".join(curr_tokens[j1:j2])
            removed_words += i2 - i1
            added_words += j2 - j1
            if del_chunk:
                spans.append({"op": "delete", "text": del_chunk})
            if add_chunk:
                spans.append({"op": "insert", "text": add_chunk})
    denom = max(1, len(prev_tokens) + len(curr_tokens))
    churn_pct = round((added_words + removed_words) / denom * 100, 1)
    return {
        "spans": spans,
        "added_words": added_words,
        "removed_words": removed_words,
        "change_ratio_pct": churn_pct,
    }


def _parse_calendar(document) -> list[dict[str, Any]]:
    meetings: list[dict[str, Any]] = []
    for panel in document.xpath('//div[contains(@class, "panel") and contains(@class, "panel-default")]'):
        heading = _text(" ".join(panel.xpath(".//h4//text()")))
        year_match = re.search(r"(20\d{2})\s+FOMC Meetings", heading)
        if not year_match:
            continue
        year = int(year_match.group(1))
        for row in panel.xpath('.//div[contains(@class, "fomc-meeting")]'):
            month_text = _text(" ".join(row.xpath('.//div[contains(@class, "fomc-meeting__month")]//text()')))
            date_text = _text(" ".join(row.xpath('.//div[contains(@class, "fomc-meeting__date")]//text()')))
            month = MONTHS.get(month_text.lower())
            days = [int(value) for value in re.findall(r"\d+", date_text)]
            if not month or not days:
                continue
            decision = date(year, month, days[-1])
            if not (2021 <= year <= 2100):
                continue
            statement_url = _link(row, r"/monetary\d{8}a\.htm$")
            implementation_url = _link(row, r"/monetary\d{8}a1\.htm$")
            minutes_url = _link(row, r"fomcminutes\d{8}\.htm$")
            projections_url = _link(row, r"fomcprojtabl\d{8}\.htm$")
            press_url = _link(row, r"pressconf\d{8}\.htm$")
            minutes_release = None
            release_match = re.search(r"Released\s+([A-Z][a-z]+\s+\d{1,2},\s+\d{4})", _text(row.text_content()))
            if release_match:
                try:
                    minutes_release = datetime.strptime(release_match.group(1), "%B %d, %Y").date().isoformat()
                except ValueError:
                    pass
            meetings.append(
                {
                    "date": decision.isoformat(),
                    "month": month_text,
                    "year": year,
                    "day_range": date_text.replace("*", "").replace("-", "–"),
                    "has_projections": "*" in date_text,
                    "statement_url": statement_url,
                    "implementation_note_url": implementation_url,
                    "minutes_url": minutes_url,
                    "minutes_released": minutes_release,
                    "sep_url": projections_url,
                    "press_conference_url": press_url,
                }
            )
    meetings.sort(key=lambda item: item["date"])
    return meetings


async def _calendar_document():
    text = await http.get_text(CALENDAR_URL, headers=HEADERS, timeout=18)
    return lxml_html.fromstring(text)


async def calendar() -> dict[str, Any]:
    """Fetch and parse the official FOMC calendar; cached for six hours."""

    async def factory() -> dict[str, Any]:
        document = await _calendar_document()
        meetings = _parse_calendar(document)
        if not meetings:
            raise ValueError("FOMC calendar structure unavailable")
        today = datetime.now(ET).date()
        past = [item for item in meetings if _date(item["date"]) and _date(item["date"]) < today]
        upcoming = [item for item in meetings if _date(item["date"]) and _date(item["date"]) >= today]
        return {
            "available": True,
            "source": "Federal Reserve Board",
            "source_url": CALENDAR_URL,
            "as_of": datetime.now(ET).isoformat(timespec="seconds"),
            "meetings": meetings,
            "past": past[-6:],
            "upcoming": upcoming[:6],
        }

    return await cache.get("fomc:calendar:v2", 6 * 3600, factory)


async def _statement_page(url: str) -> dict[str, Any]:
    async def factory() -> dict[str, Any]:
        text = await http.get_text(url, headers=HEADERS, timeout=18)
        document = lxml_html.fromstring(text)
        title = _text(" ".join(document.xpath('//div[@id="article"]//h3[contains(@class,"title")]//text()')))
        published = _text(" ".join(document.xpath('//div[@id="article"]//p[contains(@class,"article__time")]//text()')))
        paragraphs = []
        for node in document.xpath('//div[@id="article"]//p[not(ancestor::div[contains(@class,"heading")])]'):
            value = _text(node.text_content())
            if not value:
                continue
            lower = value.lower()
            if any(marker in lower for marker in (
                "for media inquiries", "implementation note", "board of governors",
                "[email", "email protected", "last update:",
            )):
                continue
            paragraphs.append(value)
        intro = next((item for item in paragraphs if "approved the following statement" in item.lower()), "")
        content = [item for item in paragraphs if item != intro]
        decision = next((item for item in content if "target range for the federal funds rate" in item.lower()), "")
        voting_para = next((item for item in content if item.lower().startswith("voting for the monetary")), "")
        dissent = next((item for item in content if item.lower().startswith("voting against")), "")
        vote_match = re.search(r"by a\s+([0-9]+(?:\s*[–-]\s*[0-9]+)?)\s+vote", intro, re.I)
        policy_body = [item for item in content if item not in (voting_para, dissent)]
        body_text = " ".join(policy_body)
        excerpt = " ".join(policy_body[:3])
        if len(excerpt) > 1100:
            excerpt = excerpt[:1100].rsplit(" ", 1)[0] + "…"
        action_info = _extract_action(decision or body_text)
        tone = _lexical_tone(body_text)
        return {
            "title": title or "FOMC statement",
            "published": published,
            "intro": intro,
            "decision": decision,
            "vote": vote_match.group(1).replace(" ", "") if vote_match else None,
            "voting_for": voting_para or None,
            "dissent": dissent or None,
            "excerpt": excerpt,
            "body_text": body_text,
            "paragraphs": policy_body,
            **action_info,
            "tone": tone,
        }

    return await cache.get(f"fomc:statement:v2:{url}", 12 * 3600, factory)


async def briefing() -> dict[str, Any]:
    """Assemble official FOMC schedule, multi-meeting statement diff, dimensions & tone telemetry."""

    try:
        schedule = await calendar()
    except Exception as exc:
        logger.warning("FOMC calendar unavailable: %s", exc)
        return {
            "available": False,
            "source": "Federal Reserve Board",
            "source_url": CALENDAR_URL,
            "error": str(exc),
            "meetings": [],
            "upcoming": [],
            "latest_statement": None,
            "latest_minutes": None,
            "latest_sep": None,
            "statement_diff": None,
            "dimensions": [],
            "tone_history": [],
        }

    today = datetime.now(ET).date()
    meetings = schedule.get("meetings") or []
    past = [item for item in meetings if _date(item["date"]) and _date(item["date"]) < today]
    upcoming = [item for item in meetings if _date(item["date"]) and _date(item["date"]) >= today]
    recent_with_statements = [item for item in past if item.get("statement_url")][-6:]
    latest_with_statement = recent_with_statements[-1] if recent_with_statements else None
    latest_minutes = next(
        (item for item in reversed(past) if item.get("minutes_url")), None
    )
    latest_sep = next(
        (item for item in reversed(past) if item.get("sep_url")), None
    )

    async def _safe_stmt(item: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
        try:
            return item, await _statement_page(item["statement_url"])
        except Exception as exc:
            logger.warning("FOMC statement %s unavailable: %s", item["date"], exc)
            return item, None

    fetched = await asyncio.gather(*(_safe_stmt(item) for item in recent_with_statements))
    parsed_list = [(item, parsed) for item, parsed in fetched if parsed]

    statement = None
    previous_statement = None
    statement_diff = None
    dimensions: list[dict[str, Any]] = []
    tone_history: list[dict[str, Any]] = []

    for item, parsed in parsed_list:
        tone = parsed.get("tone") or {}
        tone_history.append(
            {
                "date": item["date"],
                "day_range": item.get("day_range"),
                "has_projections": bool(item.get("has_projections")),
                "action": parsed.get("action"),
                "action_kind": parsed.get("action_kind"),
                "delta_bp": parsed.get("delta_bp"),
                "target_range": parsed.get("target_range"),
                "vote": parsed.get("vote"),
                "dissent": parsed.get("dissent"),
                "hawkish_count": tone.get("hawkish_count", 0),
                "dovish_count": tone.get("dovish_count", 0),
                "net_score": tone.get("net_score", 0),
                "tone_label": tone.get("label", "中性平衡"),
                "hawkish_hits": tone.get("hawkish_hits", []),
                "dovish_hits": tone.get("dovish_hits", []),
                "statement_url": item.get("statement_url"),
            }
        )

    if parsed_list:
        latest_item, latest_parsed = parsed_list[-1]
        statement = {
            **{k: v for k, v in latest_parsed.items() if k != "body_text"},
            "date": latest_item["date"],
            "url": latest_item["statement_url"],
            "implementation_note_url": latest_item.get("implementation_note_url"),
            "minutes_url": latest_item.get("minutes_url"),
            "minutes_released": latest_item.get("minutes_released"),
            "sep_url": latest_item.get("sep_url"),
        }
        prev_body = None
        if len(parsed_list) >= 2:
            prev_item, prev_parsed = parsed_list[-2]
            prev_body = prev_parsed.get("body_text") or ""
            previous_statement = {
                "date": prev_item["date"],
                "url": prev_item["statement_url"],
                "action": prev_parsed.get("action"),
                "target_range": prev_parsed.get("target_range"),
                "tone": prev_parsed.get("tone"),
            }
            diff = _statement_diff(prev_body, latest_parsed.get("body_text") or "")
            statement_diff = {
                "from_date": prev_item["date"],
                "to_date": latest_item["date"],
                **diff,
            }
        dimensions = _policy_dimensions(latest_parsed.get("body_text") or "", prev_body)
    elif latest_with_statement:
        statement = {
            "date": latest_with_statement["date"],
            "title": "FOMC statement",
            "url": latest_with_statement["statement_url"],
            "excerpt": "官方声明原文暂时不可用，请通过源链接查看。",
            "implementation_note_url": latest_with_statement.get("implementation_note_url"),
            "minutes_url": latest_with_statement.get("minutes_url"),
            "minutes_released": latest_with_statement.get("minutes_released"),
            "sep_url": latest_with_statement.get("sep_url"),
        }

    next_meeting = upcoming[0] if upcoming else None
    if next_meeting:
        target = _date(next_meeting["date"])
        next_meeting = {**next_meeting, "days_until": (target - today).days if target else None}

    return {
        "available": True,
        "source": "Federal Reserve Board",
        "source_url": CALENDAR_URL,
        "as_of": datetime.now(ET).isoformat(timespec="seconds"),
        "next_meeting": next_meeting,
        "upcoming": [
            {
                **item,
                "days_until": (
                    (_date(item["date"]) - today).days
                    if _date(item["date"])
                    else None
                ),
            }
            for item in upcoming[:4]
        ],
        "recent": list(reversed(past[-6:])),
        "latest_statement": statement,
        "previous_statement": previous_statement,
        "statement_diff": statement_diff,
        "dimensions": dimensions,
        "tone_history": tone_history,
        "latest_minutes": (
            {
                "date": latest_minutes["date"],
                "url": latest_minutes.get("minutes_url"),
                "released": latest_minutes.get("minutes_released"),
            }
            if latest_minutes
            else None
        ),
        "latest_sep": (
            {
                "date": latest_sep["date"],
                "url": latest_sep.get("sep_url"),
            }
            if latest_sep
            else None
        ),
        "note": (
            "会议日期、声明与纪要来自 Federal Reserve Board 官方页面；逐词红绿对比与五维摘录直接对齐相邻两期官方声明原文；"
            "鹰鸽词频净差基于公开词典统计（列出全部命中词），仅供政策语言演变参照，不替代研读全文。"
        ),
    }
