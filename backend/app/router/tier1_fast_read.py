"""Zero-LLM Tier-1 deterministic read responder (<60ms, read-only)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

from redis.asyncio import Redis

from app.core.utils import redis_get_str, tenant_redis_key
from app.services.state_snapshot import STATE_CACHE_KEY

BRIEFING_KEY_SUFFIX = "jarvis:briefing:latest:v1"
CALENDAR_KEY_SUFFIX = "jarvis:calendar:agenda:v1"

ANALYTICAL_RE = re.compile(
    r"\b(why|compare|suggest|plan|analyze|analysis|because|recommend)\b", re.I
)
MUTATION_RE = re.compile(
    r"\b(add|log|mark|reschedule|create|update|delete|remove|void|approve|confirm)\b",
    re.I,
)
MULTI_CLAUSE_RE = re.compile(r"\b(and|also|then)\b|(?<!\d),(?!\d)|[;+&]", re.I)

BRIEF_RE = re.compile(
    r"\b(?:morning\s+)?(?:daily\s+)?brief(?:ing)?\b|read(?:\s+me)?\s+(?:today'?s?\s+)?brief\b",
    re.I,
)
OPEN_UI_RE = re.compile(r"\b(pull\s+up|open|show|display)\b", re.I)
CALENDAR_TODAY_RE = re.compile(
    r"\b(?:calendar|schedule|meetings?|agenda)\b.*\b(?:today|this\s+morning)\b|"
    r"\bwhat(?:'s|\s+is)\s+on\s+(?:my\s+)?calendar\s+today\b|"
    r"\bnext\s+meeting\b",
    re.I,
)
CALENDAR_TOMORROW_RE = re.compile(
    r"\b(?:calendar|schedule|meetings?)\b.*\btomorrow\b|"
    r"\bwhat(?:'s|\s+is)\s+on\s+(?:my\s+)?calendar\s+tomorrow\b",
    re.I,
)
TASKS_RE = re.compile(
    r"\b(?:what\s+are\s+)?(?:my\s+)?tasks?\s+today\b|\btoday'?s?\s+tasks?\b",
    re.I,
)
HABITS_RE = re.compile(r"\bhabit(?:\s+status)?\b|\bhabits?\s+today\b", re.I)
FINANCE_RE = re.compile(r"\b(?:loan|emi|spend|expense|finance|balance|monthly\s+spend)\b", re.I)
JOBS_RE = re.compile(r"\bjob\s+(?:scout|pipeline|applications?)\b", re.I)


@dataclass
class Tier1Result:
    reply: str
    ui_command: dict[str, Any] | None = None

    def as_graph_state(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "route_mode": "deterministic",
            "specialist": "voice",
            "reply": self.reply,
        }
        if self.ui_command:
            out["ui_commands"] = [self.ui_command]
        return out


def _should_bail(text: str) -> bool:
    if ANALYTICAL_RE.search(text):
        return True
    if MUTATION_RE.search(text):
        return True
    return bool(MULTI_CLAUSE_RE.search(text))


def _format_tasks_habits(snap: dict[str, Any]) -> str:
    tasks = snap.get("tasks") or {}
    habits = snap.get("habits") or {}
    finance = snap.get("finance") or {}
    lines = [
        f"You have {tasks.get('openCount', 0)} open tasks.",
        (f"Habits today: {habits.get('completedToday', 0)}/{habits.get('total', 0)} completed."),
    ]
    loan = finance.get("loan") or {}
    if loan.get("remainingPrincipalPaise") is not None:
        remaining = int(loan["remainingPrincipalPaise"]) / 100
        lines.append(f"Loan principal remaining about ₹{remaining:,.0f}.")
    return " ".join(lines)


async def try_tier1_fast_read(
    *,
    tenant_id: str,
    user_text: str,
    redis_client: Redis | None,
    snapshot: dict[str, Any] | None,
    tier1_enabled: bool = True,
) -> Tier1Result | None:
    """Return a Tier1Result or None to fall through to LangGraph."""
    if not tier1_enabled:
        return None
    clean = user_text.strip()
    if not clean or _should_bail(clean):
        return None

    tid = tenant_id or "default"
    snap = snapshot or {}

    if BRIEF_RE.search(clean):
        raw = await redis_get_str(redis_client, tenant_redis_key(tid, BRIEFING_KEY_SUFFIX))
        if not raw:
            return None
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            return None
        summary = str(payload.get("summaryText") or "").strip()
        if not summary:
            return None
        ui_cmd = None
        if OPEN_UI_RE.search(clean) and payload.get("artifactId"):
            ui_cmd = {
                "commandId": f"uic_brief_{payload.get('artifactId', '')[:8]}",
                "action": "open_artifact",
                "artifactId": payload["artifactId"],
                "label": "Opening Morning Brief",
            }
        return Tier1Result(reply=summary, ui_command=ui_cmd)

    if CALENDAR_TODAY_RE.search(clean) or CALENDAR_TOMORROW_RE.search(clean):
        raw = await redis_get_str(redis_client, tenant_redis_key(tid, CALENDAR_KEY_SUFFIX))
        if not raw:
            return None
        try:
            agenda = json.loads(raw)
        except json.JSONDecodeError:
            return None
        day_key = "tomorrow" if CALENDAR_TOMORROW_RE.search(clean) else "today"
        events = agenda.get(day_key) or []
        if not isinstance(events, list):
            return None
        if not events:
            return Tier1Result(reply=f"Nothing scheduled on your calendar {day_key}.")
        chunks = []
        for ev in events[:8]:
            if isinstance(ev, dict):
                chunks.append(f"{ev.get('time', '')} {ev.get('title', '')}".strip())
        reply = f"Calendar {day_key}: " + "; ".join(chunks)
        ui_cmd = None
        if OPEN_UI_RE.search(clean):
            ui_cmd = {
                "commandId": "uic_schedule_cal",
                "action": "open_schedule",
                "widgetId": "calendar_clocks",
                "label": f"Opening {day_key} calendar",
            }
        return Tier1Result(reply=reply, ui_command=ui_cmd)

    if TASKS_RE.search(clean) or HABITS_RE.search(clean) or FINANCE_RE.search(clean):
        if not snap:
            raw = await redis_get_str(redis_client, tenant_redis_key(tid, STATE_CACHE_KEY))
            if raw:
                try:
                    snap = json.loads(raw)
                except json.JSONDecodeError:
                    snap = {}
        if not snap:
            return None
        return Tier1Result(reply=_format_tasks_habits(snap))

    if JOBS_RE.search(clean):
        return Tier1Result(
            reply="Job scout runs at 08:30 IST. Say open job prep to pull your kit.",
            ui_command={
                "commandId": "uic_career",
                "action": "open_route",
                "route": "/career",
                "label": "Opening Career",
            }
            if OPEN_UI_RE.search(clean)
            else None,
        )

    return None
