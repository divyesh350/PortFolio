"""Skill-run source, provider, and date-window guards."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any

_FIRECRAWL_RE = re.compile(r"\bfirecrawl\b", re.I)
_CALENDAR_RE = re.compile(r"\bcalendar\b", re.I)
_GMAIL_RE = re.compile(r"\b(?:gmail|inbox)\b", re.I)
_EMPTY_CALENDAR_RE = re.compile(r"no scheduled events", re.I)


def skill_instruction_text(skill: Any, skill_md: str = "") -> str:
    return " ".join(
        part
        for part in (
            str(getattr(skill, "name", "") or ""),
            str(getattr(skill, "description", "") or ""),
            skill_md or "",
        )
        if part
    )


def skill_prefers_firecrawl(text: str) -> bool:
    return bool(_FIRECRAWL_RE.search(text or ""))


def required_skill_reads(text: str) -> tuple[str, ...]:
    needed: list[str] = []
    if _CALENDAR_RE.search(text or ""):
        needed.append("workspace_read")
    if _GMAIL_RE.search(text or ""):
        needed.append("gmail_check_attention")
    return tuple(needed)


def executed_tool_names(tool_results: list[dict[str, Any]]) -> set[str]:
    names: set[str] = set()
    for row in tool_results:
        name = str(row.get("tool") or "").strip()
        if name:
            names.add(name)
    return names


def missing_skill_reads(required: tuple[str, ...], tool_results: list[dict[str, Any]]) -> list[str]:
    executed = executed_tool_names(tool_results)
    return [name for name in required if name not in executed]


def skill_news_window_hours(text: str) -> int | None:
    raw = text or ""
    hours = re.search(r"last\s+(\d+)\s+hours?", raw, re.I)
    if hours:
        return max(1, int(hours.group(1)))
    days = re.search(r"last\s+(\d+)\s+days?", raw, re.I)
    if days:
        return max(1, int(days.group(1))) * 24
    if re.search(r"\b(?:last|past)\s+24\s+hours?\b|\btoday\b|\bpast day\b", raw, re.I):
        return 24
    if re.search(r"\b(?:this week|last 7 days|past week)\b", raw, re.I):
        return 168
    return None


def _parse_published_at(value: str) -> datetime | None:
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    except ValueError:
        pass
    try:
        parsed = parsedate_to_datetime(raw)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    except (TypeError, ValueError, IndexError):
        return None


def filter_news_items_for_window(
    items: list[Any],
    *,
    window_hours: int | None,
    now: datetime | None = None,
) -> list[Any]:
    if not window_hours:
        return items
    cutoff = (now or datetime.now(UTC)) - timedelta(hours=window_hours)
    kept: list[Any] = []
    for item in items:
        if not isinstance(item, dict):
            kept.append(item)
            continue
        published = _parse_published_at(str(item.get("publishedAt") or ""))
        if published is None or published >= cutoff:
            kept.append(item)
    return kept


def apply_news_window_to_tool_results(
    tool_results: list[dict[str, Any]],
    *,
    window_hours: int | None,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    if not window_hours:
        return tool_results
    filtered: list[dict[str, Any]] = []
    for row in tool_results:
        result = row.get("result")
        if not isinstance(result, dict):
            filtered.append(row)
            continue
        next_result = dict(result)
        data = next_result.get("data")
        if isinstance(next_result.get("results"), list):
            next_result["results"] = filter_news_items_for_window(
                next_result["results"], window_hours=window_hours, now=now
            )
        if isinstance(data, dict) and isinstance(data.get("results"), list):
            next_data = dict(data)
            next_data["results"] = filter_news_items_for_window(
                data["results"], window_hours=window_hours, now=now
            )
            next_result["data"] = next_data
        filtered.append({**row, "result": next_result})
    return filtered


def calendar_events_from_tool_results(tool_results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for row in tool_results:
        if row.get("tool") != "workspace_read":
            continue
        result = row.get("result")
        if isinstance(result, dict) and isinstance(result.get("events"), list):
            events.extend(item for item in result["events"] if isinstance(item, dict))
    return events


def rewrite_false_empty_calendar(output: str, tool_results: list[dict[str, Any]]) -> str:
    events = calendar_events_from_tool_results(tool_results)
    if not events or not _EMPTY_CALENDAR_RE.search(output or ""):
        return output
    titles = [
        str(event.get("summary") or event.get("title") or "Untitled event") for event in events[:8]
    ]
    note = "Calendar read found " + str(len(events)) + " event(s): " + "; ".join(titles) + "."
    return (
        _EMPTY_CALENDAR_RE.sub("Calendar events are listed below", output).rstrip() + "\n\n" + note
    )


def coverage_note_for_missing_reads(missing: list[str]) -> str:
    labels = {
        "workspace_read": "Calendar",
        "gmail_check_attention": "Gmail",
    }
    named = [labels.get(name, name) for name in missing]
    if not named:
        return ""
    return "Required sources were not read: " + ", ".join(named) + "."
