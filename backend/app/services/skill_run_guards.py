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
_EMPTY_GMAIL_RE = re.compile(
    r"\b(?:inbox is empty|empty inbox|0 unread(?: emails?)?|no unread(?: emails?)?)\b",
    re.I,
)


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
    if is_daily_brief_skill(text or "") and "life_os_read" not in needed:
        needed.append("life_os_read")
    return tuple(needed)


def executed_tool_names(tool_results: list[dict[str, Any]]) -> set[str]:
    names: set[str] = set()
    for row in tool_results:
        name = str(row.get("tool") or "").strip()
        if name:
            names.add(name)
    return names


def successful_reads(
    receipts: list[Any],
    *,
    run_id: str,
    scope: str,
    now: datetime | None = None,
) -> set[str]:
    from app.services.execution_receipt import ToolReceipt, receipt_is_success

    current = now or datetime.now(UTC)
    names: set[str] = set()
    for item in receipts:
        receipt = item if isinstance(item, ToolReceipt) else None
        if receipt is None and isinstance(item, dict):
            receipt = ToolReceipt.from_dict(item)
        if receipt is None:
            continue
        if receipt_is_success(receipt, run_id=run_id, scope=scope, now=current):
            names.add(receipt.tool)
    return names


def missing_skill_reads(
    required: tuple[str, ...],
    tool_results: list[dict[str, Any]],
    *,
    run_id: str | None = None,
    scope: str | None = None,
    now: datetime | None = None,
) -> list[str]:
    receipts = [row.get("receipt") for row in tool_results if isinstance(row.get("receipt"), dict)]
    if run_id and scope and receipts:
        executed = successful_reads(receipts, run_id=run_id, scope=scope, now=now)
        return [name for name in required if name not in executed]
    if receipts:
        executed = {
            str(item.get("tool") or "")
            for item in receipts
            if item.get("status") in {"succeeded", "empty"} and item.get("validated")
        }
        return [name for name in required if name not in executed]
    # Legacy rows without receipts still fail closed on errors; a bare tool name is not proof.
    succeeded: set[str] = set()
    for row in tool_results:
        result = row.get("result")
        name = str(row.get("tool") or "").strip()
        if not name or not isinstance(result, dict):
            continue
        if result.get("ok") is False or result.get("error"):
            continue
        if result.get("ok") is True or any(
            key in result for key in ("events", "items", "tasks", "projects", "hits")
        ):
            succeeded.add(name)
    return [name for name in required if name not in succeeded]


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


def is_daily_brief_skill(text: str) -> bool:
    raw = text or ""
    return bool(
        re.search(r"\bdaily brief\b", raw, re.I)
        or (
            re.search(r"\bcalendar\b", raw, re.I)
            and re.search(r"\b(?:gmail|inbox|life os|free)\b", raw, re.I)
        )
    )


def is_news_skill(text: str) -> bool:
    return bool(re.search(r"\b(?:news|headlines|tech news)\b", text or "", re.I))


def news_search_query(skill_name: str, skill_description: str, fallback: str) -> str:
    raw = " ".join(part for part in (skill_name, skill_description, fallback) if part)
    cleaned = re.sub(r"\bfirecrawl(?:_v2|_news)?\b", " ", raw, flags=re.I)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:240] or (skill_name or "technology news")


def _event_bounds(event: dict[str, Any]) -> tuple[datetime | None, datetime | None]:
    def _parse(value: Any) -> datetime | None:
        if isinstance(value, dict):
            raw = str(value.get("dateTime") or value.get("date") or "")
        else:
            raw = str(value or "")
        if not raw:
            return None
        try:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
        except ValueError:
            return None

    return _parse(event.get("start")), _parse(event.get("end"))


def compute_day_free_windows(
    events: list[dict[str, Any]],
    schedules: list[dict[str, Any]] | None,
    *,
    day_start: datetime,
    day_end: datetime,
    work_start_hour: int = 9,
    work_end_hour: int = 18,
) -> list[tuple[datetime, datetime]]:
    """Return free intervals inside the local work day after busy calendar/schedule blocks."""
    busy: list[tuple[datetime, datetime]] = []
    for event in events:
        start, end = _event_bounds(event)
        if start is None:
            continue
        finish = end or (start + timedelta(hours=1))
        tz = day_start.tzinfo
        if tz is not None:
            start = start.astimezone(tz)
            finish = finish.astimezone(tz)
        busy.append((start, finish))
    for row in schedules or []:
        if not isinstance(row, dict) or row.get("isPaused") or row.get("isActive") is False:
            continue
        start_raw = str(row.get("startTime") or "")
        end_raw = str(row.get("endTime") or "")
        if not start_raw:
            continue
        try:
            sh, sm = (int(part) for part in start_raw.split(":")[:2])
            eh, em = (int(part) for part in end_raw.split(":")[:2]) if end_raw else (sh + 1, sm)
        except ValueError:
            continue
        start = day_start.replace(hour=sh, minute=sm, second=0, microsecond=0)
        end = day_start.replace(hour=eh, minute=em, second=0, microsecond=0)
        if end <= start:
            end = start + timedelta(hours=1)
        busy.append((start, end))
    window_start = day_start.replace(hour=work_start_hour, minute=0, second=0, microsecond=0)
    window_end = day_start.replace(hour=work_end_hour, minute=0, second=0, microsecond=0)
    if window_end > day_end:
        window_end = day_end
    busy = sorted(
        (
            (max(start, window_start), min(end, window_end))
            for start, end in busy
            if end > window_start and start < window_end
        ),
        key=lambda item: item[0],
    )
    free: list[tuple[datetime, datetime]] = []
    cursor = window_start
    for start, end in busy:
        if start > cursor:
            free.append((cursor, start))
        if end > cursor:
            cursor = end
    if cursor < window_end:
        free.append((cursor, window_end))
    return [(start, end) for start, end in free if end - start >= timedelta(minutes=30)]


def format_free_windows(windows: list[tuple[datetime, datetime]]) -> str:
    if not windows:
        return "No free work windows of 30 minutes or more remain today."
    lines = ["Free windows computed from Calendar and active schedules:"]
    for start, end in windows:
        lines.append(f"- {start.strftime('%H:%M')}-{end.strftime('%H:%M')}")
    return "\n".join(lines)


def filter_life_os_for_daily_brief(
    snapshot: dict[str, Any],
    *,
    day_end: datetime,
) -> dict[str, Any]:
    filtered = dict(snapshot)
    reminders = []
    for row in snapshot.get("reminders") or []:
        if not isinstance(row, dict):
            continue
        if row.get("isPaused") or row.get("isCompleted"):
            continue
        due_raw = str(row.get("dueAt") or "")
        if due_raw:
            try:
                due = datetime.fromisoformat(due_raw.replace("Z", "+00:00"))
                if due.tzinfo is None:
                    due = due.replace(tzinfo=UTC)
                if due > day_end:
                    continue
            except ValueError:
                pass
        reminders.append(row)
    filtered["reminders"] = reminders
    tasks = []
    for row in snapshot.get("tasks") or []:
        if not isinstance(row, dict):
            continue
        status = str(row.get("status") or "").lower()
        if status in {"completed", "done", "cancelled", "canceled"}:
            continue
        tasks.append(row)
    filtered["tasks"] = tasks
    return filtered


def ensure_gmail_section(output: str, tool_results: list[dict[str, Any]]) -> str:
    if re.search(r"(?im)^(?:#+ |\*\*)?gmail\b", output or ""):
        return output
    gmail = next(
        (
            row.get("result")
            for row in tool_results
            if row.get("tool") == "gmail_check_attention" and isinstance(row.get("result"), dict)
        ),
        None,
    )
    if not isinstance(gmail, dict):
        return output
    lines = ["", "## Gmail"]
    if gmail.get("ok") is False or gmail.get("error"):
        lines.append(str(gmail.get("error") or "Gmail could not be read."))
    else:
        count = int(gmail.get("attentionCount") or 0)
        lines.append(f"{count} unread email(s) require attention.")
        for item in (gmail.get("items") or [])[:6]:
            if isinstance(item, dict):
                lines.append(
                    f"- [{item.get('urgency') or 'normal'}] {item.get('subject') or 'Untitled'} "
                    f"from {item.get('sender') or 'unknown'}"
                )
    return (output or "").rstrip() + "\n" + "\n".join(lines)


def rewrite_false_empty_gmail(output: str, tool_results: list[dict[str, Any]]) -> str:
    gmail = next(
        (
            row.get("result")
            for row in tool_results
            if row.get("tool") == "gmail_check_attention" and isinstance(row.get("result"), dict)
        ),
        None,
    )
    if not isinstance(gmail, dict):
        return output
    failed = gmail.get("ok") is False or bool(gmail.get("error"))
    if not failed or not _EMPTY_GMAIL_RE.search(output or ""):
        return output
    from app.core.redaction import redact_secrets

    note = redact_secrets(str(gmail.get("error") or "Gmail could not be read."))
    rewritten = _EMPTY_GMAIL_RE.sub("Gmail inbox status is unavailable", output)
    return rewritten.rstrip() + "\n\nGmail could not be read: " + note


def coverage_note_for_missing_reads(missing: list[str]) -> str:
    labels = {
        "workspace_read": "Calendar",
        "gmail_check_attention": "Gmail",
    }
    named = [labels.get(name, name) for name in missing]
    if not named:
        return ""
    return "Required sources were not read: " + ", ".join(named) + "."
