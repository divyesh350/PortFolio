"""Chat follow-ups that edit the active approval draft without deciding it."""

from __future__ import annotations

import re
from typing import Any
from uuid import uuid4

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import resolve_account_scope
from app.db.models.jarvis import JarvisProposal
from app.services.approval_drafts import patch_proposal_draft, serialize_proposal_detail

_LOOKS_GOOD_RE = re.compile(
    r"^\s*(?:looks good|looks fine|that looks good|that's good|thats good)\s*[.!]?\s*$",
    re.IGNORECASE,
)
_ADD_DESCRIPTION_RE = re.compile(r"^\s*add a description(?: too)?\s*[.!]?\s*$", re.IGNORECASE)
_SET_DESCRIPTION_RE = re.compile(r"^\s*set (?:the )?description to\s+(.+)$", re.IGNORECASE)
_PRIORITY_RE = re.compile(
    r"\b(?:make (?:this|it)|set(?: this)?(?: to)?)\s+(high|medium|low)(?:\s+priority)?\b",
    re.IGNORECASE,
)
_DUE_RE = re.compile(r"\b(?:due|deadline)\s+(.+)$", re.IGNORECASE)
_ESTIMATE_RE = re.compile(
    r"\b(?:effort|estimate)\s*(?:to|=)?\s*(\d+)\s*(?:min|minutes)?\b", re.IGNORECASE
)


async def load_active_session_draft(db: AsyncSession, session_id: str) -> JarvisProposal | None:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(JarvisProposal)
                .where(
                    JarvisProposal.sessionId == session_id,
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                    JarvisProposal.status.in_(("draft", "pending")),
                )
                .order_by(desc(JarvisProposal.updatedAt), desc(JarvisProposal.createdAt))
            )
        )
        .scalars()
        .all()
    )
    return rows[0] if rows else None


def parse_draft_edit(prompt: str) -> dict[str, Any] | None:
    text = (prompt or "").strip()
    if not text:
        return None
    set_fields: dict[str, Any] = {}
    instruction = ""
    if _ADD_DESCRIPTION_RE.match(text):
        instruction = "Add a description"
    set_m = _SET_DESCRIPTION_RE.match(text)
    if set_m:
        set_fields["description"] = set_m.group(1).strip(" .")
    pri_m = _PRIORITY_RE.search(text)
    if pri_m:
        set_fields["priority"] = pri_m.group(1).lower()
    due_m = _DUE_RE.search(text)
    if due_m:
        set_fields["dueDate"] = due_m.group(1).strip(" .")
    est_m = _ESTIMATE_RE.search(text)
    if est_m:
        set_fields["estimatedMinutes"] = int(est_m.group(1))
    if "shorten the description" in text.lower():
        instruction = "Shorten the description"
    if not set_fields and not instruction:
        return None
    return {"set": set_fields, "instruction": instruction}


async def handle_draft_conversation(
    db: AsyncSession,
    *,
    session_id: str | None,
    prompt: str,
) -> dict[str, Any] | None:
    if not session_id:
        return None
    active = await load_active_session_draft(db, session_id)
    if active is None:
        return None
    if _LOOKS_GOOD_RE.match(prompt or ""):
        return {
            "reply": (
                f"Draft {active.revision} is ready. Use **Approve** on the review card "
                "to save it. I will not approve from chat."
            ),
            "model": "approval_draft",
            "proposals": [serialize_proposal_detail(active)],
            "focusApprove": True,
        }
    edit = parse_draft_edit(prompt)
    if edit is None:
        return None
    set_fields = dict(edit["set"])
    if edit["instruction"]:
        payload = active.payload if isinstance(active.payload, dict) else {}
        after = dict(payload.get("after") or {})
        title = str(after.get("title") or after.get("name") or "this record")
        if "shorten" in edit["instruction"].lower() and after.get("description"):
            words = str(after["description"]).split()
            set_fields["description"] = " ".join(words[: max(4, len(words) // 2)])
        else:
            set_fields["description"] = (
                f"{title}: complete the requested work and verify the saved record matches this preview."
            )
    if not set_fields:
        return None
    patched = await patch_proposal_draft(
        db,
        active,
        base_revision=int(active.revision or 1),
        edit_id=f"chat-{uuid4().hex[:10]}",
        set_fields=set_fields,
        clear_fields=[],
    )
    origins = dict(patched.get("fieldOrigins") or {})
    if "description" in set_fields and edit["instruction"]:
        origins["description"] = "generated"
        active.draftJson = {**(active.draftJson or {}), "fieldOrigins": origins}
        await db.commit()
        patched = serialize_proposal_detail(active)
    changed = ", ".join(set_fields)
    return {
        "reply": (
            f"Draft {patched['revision']} now updates {changed}. "
            "Review the card and approve when it matches what you want."
        ),
        "model": "approval_draft",
        "proposals": [patched],
    }


def same_draft_follow_up(
    existing: JarvisProposal, entity: str, operation: str, data: dict[str, Any]
) -> bool:
    payload = existing.payload if isinstance(existing.payload, dict) else {}
    if str(payload.get("entity") or "") != entity:
        return False
    if operation != "create" or str(payload.get("operation") or "") != "create":
        return False
    after = payload.get("after") if isinstance(payload.get("after"), dict) else {}
    new_title = str(data.get("title") or data.get("name") or "").strip()
    old_title = str(after.get("title") or after.get("name") or "").strip()
    return not (new_title and old_title and new_title.lower() != old_title.lower())
