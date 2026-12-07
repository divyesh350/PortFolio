"""
File: outbound_guards.py
Description: Outbound ID scrubbing, ActionChip builders, and anti-hallucination mutation guards.

Responsibilities:
    - Strip internal CUID/UUID tokens from user-facing replies (`strip_internal_ids`).
    - Verify past-tense mutation claims against executed tool receipts (`verify_mutation_receipts`).
    - Build structured ActionChip payloads for Web Chat and Telegram inline buttons.

Dependencies:
    - re

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import re
from typing import Any

_INTERNAL_ID_RE = re.compile(
    r"\b(?:id|taskId|goalId|projectId|proposalId)\s*[:=]\s*[a-zA-Z0-9_-]{8,}\b|\bc[a-z0-9]{18,}\b"
)
_MUTATION_CLAIM_RE = re.compile(
    r"\b(created|updated|marked|completed|logged|scheduled|deleted|added|drafted|queued)\b",
    re.IGNORECASE,
)


def strip_internal_ids(text: str) -> str:
    """Remove raw database IDs and CUIDs before returning outbound replies."""
    cleaned = _INTERNAL_ID_RE.sub("", text or "")
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()


def format_outbound_message(text: str, *, voice_mode: bool = False) -> str:
    """Sanitize outbound text and strip markdown when speaking over voice."""
    scrubbed = strip_internal_ids(text)
    if voice_mode:
        scrubbed = re.sub(r"[*_`#>]+", "", scrubbed)
        scrubbed = re.sub(r"\s+", " ", scrubbed).strip()
    return scrubbed


def verify_mutation_receipts(
    reply_text: str,
    executed_tools: list[dict[str, Any]],
) -> tuple[str, bool]:
    """Ensure LLM does not hallucinate completed writes when zero write tools succeeded."""
    successful_writes = [
        t for t in executed_tools if t.get("ok") is True and t.get("isWrite") is True
    ]
    if successful_writes:
        return reply_text, False

    if _MUTATION_CLAIM_RE.search(reply_text or ""):
        return (
            (
                "I haven't committed any database changes on this turn yet. "
                "Please confirm the exact item and action you want me to run."
            ),
            True,
        )
    return reply_text, False


def build_task_action_chips(tasks: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Build paired Complete / Keep Pending chips for open tasks (no IDs in labels)."""
    chips: list[dict[str, str]] = []
    for task in tasks[:4]:
        if task.get("status") == "completed":
            continue
        title = str(task.get("title") or "Task")[:36]
        tid = str(task.get("id") or "")
        if not tid:
            continue
        chips.append({"kind": "task_complete", "taskId": tid, "label": f"✅ Mark Done: {title}"})
        chips.append({"kind": "task_not_done", "taskId": tid, "label": "⏳ Not Complete"})
    return chips


def build_habit_action_chips(habits: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Build paired Mark / Not Marked chips for today's habits."""
    chips: list[dict[str, str]] = []
    for habit in habits[:4]:
        name = str(habit.get("name") or "")[:32]
        if not name:
            continue
        if habit.get("completedToday"):
            chips.append(
                {"kind": "habit_unmark", "habitName": name, "label": f"✕ Not Marked: {name}"}
            )
        else:
            chips.append({"kind": "habit_mark", "habitName": name, "label": f"✅ Mark: {name}"})
    return chips


def build_gmail_draft_action_chip(
    draft_url: str,
    label: str = "Open Gmail Draft",
) -> dict[str, str]:
    """Build clickable `gmail_open_draft` ActionChip matching CommandChatV9 schema."""
    safe_url = (draft_url or "").strip() or "https://mail.google.com/mail/u/0/#drafts"
    return {
        "id": f"gmail_open_draft:{safe_url[-24:]}",
        "kind": "gmail_open_draft",
        "label": label.strip()[:32] or "Open Gmail Draft",
        "draftUrl": safe_url,
    }


def build_proposal_action_chips(
    proposal_id: str,
    *,
    approve_label: str = "✅ Approve",
    reject_label: str = "✕ Reject",
) -> list[dict[str, str]]:
    """Build paired Approve / Reject ActionChips for a pending `JarvisProposal`."""
    return [
        {
            "id": f"proposal_approve:{proposal_id}",
            "kind": "proposal_approve",
            "label": approve_label[:32],
            "proposalId": proposal_id,
        },
        {
            "id": f"proposal_reject:{proposal_id}",
            "kind": "proposal_reject",
            "label": reject_label[:32],
            "proposalId": proposal_id,
        },
    ]
