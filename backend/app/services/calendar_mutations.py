"""Calendar mutation routing, title matching, and tool-shaped reply recovery."""

from __future__ import annotations

import json
import re
from typing import Any

LIFE_OS_CRUD_ENTITIES = frozenset(
    {
        "project",
        "task",
        "subtask",
        "habit",
        "habit_log",
        "goal",
        "area",
        "finance_entry",
        "finance_budget",
        "recurring_commitment",
        "reminder",
        "schedule",
    }
)
LIFE_OS_CRUD_OPS = frozenset({"create", "update", "delete"})

_MUTATION_RE = re.compile(
    r"\b(?:create|add|update|delete|remove|reschedule|cancel|clear|drop)\b",
    re.I,
)
_DELETE_RE = re.compile(r"\b(?:delete|remove|cancel|clear|drop)\b", re.I)
_CALENDAR_CTX_RE = re.compile(r"\b(?:calendar|events?|meetings?)\b", re.I)
_LIFE_OS_CTX_RE = re.compile(
    r"\b(?:tasks?|projects?|habits?|goals?|budgets?|reminders?|expenses?|schedules?|todos?)\b",
    re.I,
)
_BULK_RE = re.compile(
    r"\b(?:all|everything|every|rest|remaining|others?|the others)\b",
    re.I,
)
_EXCEPT_RE = re.compile(
    r"\b(?:except(?: for)?|excluding|besides|other than|apart from)\b[:\s]*(.+)$",
    re.I,
)
_TOOL_NAME_RE = re.compile(r"\b(propose_crud|workspace_propose)\b", re.I)
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.I | re.S)
_GOOGLE_CALENDAR_ONLY = "Use Google Calendar for guest, series, all-day or shared calendar changes."


def is_mutation_prompt(prompt: str) -> bool:
    return bool(_MUTATION_RE.search(prompt or ""))


def is_calendar_delete_prompt(prompt: str, previous_reply: str | None = None) -> bool:
    text = prompt or ""
    if not _DELETE_RE.search(text):
        return False
    if _LIFE_OS_CTX_RE.search(text) and not _CALENDAR_CTX_RE.search(text):
        return False
    return bool(_CALENDAR_CTX_RE.search(text) or previous_listed_calendar(previous_reply))


def previous_listed_calendar(previous_reply: str | None) -> bool:
    text = previous_reply or ""
    if not text.strip():
        return False
    low = text.lower()
    return (
        "calendar has" in low or "calendar read" in low or ("event(s)" in low and "calendar" in low)
    )


def infer_mutation_agents(prompt: str, previous_reply: str | None = None) -> list[str]:
    """Pick write-capable specialists when a CRUD prompt matched none."""
    if not is_mutation_prompt(prompt):
        return []
    if _CALENDAR_CTX_RE.search(prompt or "") or previous_listed_calendar(previous_reply):
        return ["workspace"]
    return ["life_os"]


def mutation_write_tools(agents: list[str]) -> tuple[str, ...]:
    tools: list[str] = []
    if "workspace" in agents:
        tools.extend(("workspace_read", "workspace_propose"))
    if "life_os" in agents:
        tools.extend(("life_os_read", "propose_crud"))
    return tuple(tools)


def _split_titles(raw: str) -> list[str]:
    parts = re.split(r"\s*(?:,|/|&|\band\b)\s*", raw.strip(" .?!"), flags=re.I)
    titles: list[str] = []
    for part in parts:
        cleaned = part.strip(" \"'`")
        cleaned = re.sub(r"^(?:the|my)\s+", "", cleaned, flags=re.I).strip()
        if len(cleaned) >= 2:
            titles.append(cleaned)
    return titles


def extract_exclude_titles(prompt: str, payload: dict[str, Any] | None = None) -> list[str]:
    titles: list[str] = []
    filt = payload.get("filter") if isinstance(payload, dict) else None
    if isinstance(filt, dict):
        raw = filt.get("exclude_title_contains") or filt.get("excludeTitleContains") or []
        if isinstance(raw, str):
            titles.extend(_split_titles(raw))
        elif isinstance(raw, list):
            titles.extend(str(item).strip() for item in raw if str(item).strip())
    match = _EXCEPT_RE.search(prompt or "")
    if match:
        titles.extend(_split_titles(match.group(1)))
    seen: set[str] = set()
    unique: list[str] = []
    for title in titles:
        key = title.casefold()
        if key not in seen:
            seen.add(key)
            unique.append(title)
    return unique


def _title_contains(title: str, needles: list[str]) -> bool:
    hay = title.casefold()
    return any(needle.casefold() in hay or hay in needle.casefold() for needle in needles)


def event_block_reason(event: dict[str, Any]) -> str | None:
    start = event.get("start") if isinstance(event.get("start"), dict) else {}
    organizer = event.get("organizer") if isinstance(event.get("organizer"), dict) else {}
    if (
        event.get("recurrence")
        or event.get("recurringEventId")
        or event.get("attendees")
        or organizer.get("self") is False
        or not start.get("dateTime")
    ):
        return _GOOGLE_CALENDAR_ONLY
    if not event.get("id") or not event.get("etag"):
        return "Read the calendar and choose one event first."
    return None


def select_calendar_delete_targets(
    events: list[dict[str, Any]],
    prompt: str,
    payload: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], str]]]:
    """Return eligible delete targets and skipped events with reasons."""
    exclude = extract_exclude_titles(prompt, payload)
    titled = [
        event
        for event in events
        if isinstance(event, dict) and str(event.get("summary") or event.get("title") or "").strip()
    ]
    remaining = [
        event
        for event in titled
        if not _title_contains(str(event.get("summary") or event.get("title") or ""), exclude)
    ]
    prompt_low = (prompt or "").casefold()
    named = []
    for event in remaining:
        title = str(event.get("summary") or event.get("title") or "").strip()
        if title and title.casefold() in prompt_low:
            named.append(event)
    bulk = bool(
        _BULK_RE.search(prompt or "")
        or exclude
        or str((payload or {}).get("action") or "").lower() == "delete"
    )
    if named and not exclude and not _BULK_RE.search(prompt or ""):
        chosen = named
    elif bulk or exclude or (len(remaining) == 1 and _DELETE_RE.search(prompt or "")):
        chosen = remaining
    else:
        chosen = named

    eligible: list[dict[str, Any]] = []
    skipped: list[tuple[dict[str, Any], str]] = []
    for event in chosen:
        reason = event_block_reason(event)
        if reason:
            skipped.append((event, reason))
        else:
            eligible.append(event)
    return eligible, skipped


def _extract_json_object(text: str) -> dict[str, Any] | None:
    fence = _JSON_FENCE_RE.search(text or "")
    raw = fence.group(1) if fence else None
    if raw is None:
        start = (text or "").find("{")
        end = (text or "").rfind("}")
        if start >= 0 and end > start:
            raw = text[start : end + 1]
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def looks_like_tool_json_reply(text: str) -> bool:
    raw = text or ""
    if not raw.strip():
        return False
    if _TOOL_NAME_RE.search(raw) and "{" in raw:
        return True
    payload = _extract_json_object(raw)
    if not payload:
        return False
    if payload.get("type") == "calendar_event" and payload.get("action"):
        return True
    return bool(
        payload.get("entity") and payload.get("operation") and "propose_crud" in raw.lower()
    )


def parse_tool_shaped_reply(text: str) -> dict[str, Any] | None:
    """Recover a tool call the model printed as chat text."""
    if not looks_like_tool_json_reply(text):
        return None
    payload = _extract_json_object(text) or {}
    name_match = _TOOL_NAME_RE.search(text or "")
    tool_name = name_match.group(1).lower() if name_match else ""
    calendar_shaped = (
        str(payload.get("type") or "").lower() == "calendar_event"
        or (
            str(payload.get("action") or "").lower() in {"create", "update", "delete"}
            and not payload.get("entity")
        )
        or tool_name == "workspace_propose"
    )
    if calendar_shaped:
        return {"kind": "calendar", "tool": "workspace_propose", "payload": payload}
    entity = str(payload.get("entity") or "").strip().lower()
    operation = str(payload.get("operation") or payload.get("action") or "").strip().lower()
    if entity in LIFE_OS_CRUD_ENTITIES and operation in LIFE_OS_CRUD_OPS:
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        return {
            "kind": "propose_crud",
            "tool": "propose_crud",
            "payload": {
                "entity": entity,
                "operation": operation,
                "data": data,
                "targetId": payload.get("targetId"),
                "matchTitle": payload.get("matchTitle"),
                "summary": payload.get("summary"),
            },
        }
    return {"kind": "invalid", "tool": tool_name or "unknown", "payload": payload}


def calendar_delete_reply(
    *,
    queued: list[dict[str, Any]],
    skipped: list[tuple[dict[str, Any], str]],
    unmatched: bool,
    events: list[dict[str, Any]],
) -> str:
    lines: list[str] = []
    if queued:
        lines.append(
            f"Queued {len(queued)} calendar delete proposal(s). Approve or reject from the UI."
        )
        for prop in queued:
            lines.append(f"- {prop.get('summary') or 'Delete calendar event'}")
    if skipped:
        lines.append("These events stay on Google Calendar:")
        for event, reason in skipped:
            title = event.get("summary") or event.get("title") or "Untitled event"
            lines.append(f"- **{title}**: {reason}")
    if unmatched:
        lines.append("I could not match those titles to today's calendar events.")
        if events:
            lines.append("Today's events:")
            for event in events[:12]:
                title = event.get("summary") or event.get("title") or "Untitled event"
                lines.append(f"- {title}")
        else:
            lines.append("Calendar read returned 0 events for that day.")
    if not lines:
        lines.append("No eligible calendar events matched that delete request.")
    return "\n".join(lines)


def tool_json_clarification() -> str:
    return (
        "I need a clearer change request before I can queue an approval. "
        "Name the task, reminder, or calendar event to create, update, or delete."
    )
