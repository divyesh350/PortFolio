"""Chat follow-ups that edit the active approval draft without deciding it."""

from __future__ import annotations

import re
from typing import Any
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import JarvisProposal
from app.services.approval_drafts import patch_proposal_draft, serialize_proposal_detail
from app.services.approvals.interpretation import (
    interpret_draft_edit_deterministic,
    interpret_draft_edit_with_provenance,
)
from app.services.approvals.suggestions import suggest_proposal_fields
from app.services.approvals.targets import list_session_drafts, resolve_draft_target
from app.services.feature_flags import langchain_draft_edits_enabled

_LOOKS_GOOD_RE = re.compile(
    r"^\s*(?:looks good|looks fine|that looks good|that's good|thats good)\s*[.!]?\s*$",
    re.IGNORECASE,
)


async def load_active_session_draft(db: AsyncSession, session_id: str) -> JarvisProposal | None:
    drafts = await list_session_drafts(db, session_id)
    return drafts[0] if len(drafts) == 1 else None


def parse_draft_edit(prompt: str) -> dict[str, Any] | None:
    parsed = interpret_draft_edit_deterministic(prompt)
    if parsed is None:
        return None
    instruction = "Add a description" if "description" in parsed.generate else ""
    if "shorten the description" in (prompt or "").lower():
        instruction = "Shorten the description"
    set_fields = dict(parsed.set)
    if parsed.resolveTime:
        set_fields[parsed.resolveTime["field"]] = parsed.resolveTime["expression"]
    return {"set": set_fields, "instruction": instruction, "generate": parsed.generate}


async def handle_draft_conversation(
    db: AsyncSession,
    *,
    session_id: str | None,
    prompt: str,
    focused_id: str | None = None,
    displayed_ids: list[str] | None = None,
    redis_client: Any = None,
) -> dict[str, Any] | None:
    if not session_id:
        return None
    drafts = await list_session_drafts(db, session_id)
    if not drafts:
        return None
    if _LOOKS_GOOD_RE.match(prompt or ""):
        target = resolve_draft_target(
            drafts, prompt, focused_id=focused_id, displayed_ids=displayed_ids
        )
        active = target["proposal"]
        if active is None:
            return {
                "reply": str(target.get("question") or "Which draft should I review?"),
                "model": "approval_draft",
                "proposals": [serialize_proposal_detail(row) for row in drafts],
                "choices": target.get("choices") or [],
            }
        return {
            "reply": (
                f"Draft {active.revision} is ready. Use **Approve** on the review card "
                "to save it. I will not approve from chat."
            ),
            "model": "approval_draft",
            "proposals": [serialize_proposal_detail(active)],
            "focusApprove": True,
            "focusProposalId": active.id,
        }
    target = resolve_draft_target(
        drafts, prompt, focused_id=focused_id, displayed_ids=displayed_ids
    )
    if target["proposal"] is None:
        if (
            interpret_draft_edit_deterministic(prompt) is None
            and not langchain_draft_edits_enabled()
        ):
            return None
        return {
            "reply": str(target.get("question") or "Which draft should I edit?"),
            "model": "approval_draft",
            "proposals": [serialize_proposal_detail(row) for row in drafts],
            "choices": target.get("choices") or [],
        }
    active = target["proposal"]
    base_revision = int(active.revision or 1)
    payload = active.payload if isinstance(active.payload, dict) else {}
    entity = str(payload.get("entity") or "")
    result = await interpret_draft_edit_with_provenance(
        prompt,
        entity=entity or "task",
        kind=active.kind,
        db=db,
        redis_client=redis_client,
    )
    if result.path == "route_to_chat" or result.interpretation is None:
        return None
    interpretation = result.interpretation
    if interpretation.unresolved:
        return {
            "reply": interpretation.unresolved[0],
            "model": "approval_draft",
            "proposals": [serialize_proposal_detail(active)],
            "interpreter": result.path,
            "interpreterReason": result.reason_code,
            "schemaVersion": result.schema_version,
        }
    set_fields = dict(interpretation.set)
    origins: dict[str, str] = {}
    suggestion_meta: dict[str, Any] = {}
    generate_fields = [
        field
        for field in interpretation.generate
        if field not in set_fields and field not in interpretation.clear
    ]
    if generate_fields:
        suggestion_meta = await suggest_proposal_fields(
            active,
            base_revision=base_revision,
            fields=generate_fields,
            instruction=prompt,
            db=db,
            redis_client=redis_client,
        )
        set_fields.update(suggestion_meta["suggestions"])
        origins.update(suggestion_meta["origins"])
    for field in interpretation.clear:
        set_fields.pop(field, None)
    if not set_fields and not interpretation.clear:
        return None
    patched = await patch_proposal_draft(
        db,
        active,
        base_revision=base_revision,
        edit_id=str(uuid4()),
        set_fields=set_fields,
        clear_fields=list(interpretation.clear),
        field_origins=origins,
    )
    changed_list = list(set_fields) + list(interpretation.clear)
    changed = ", ".join(changed_list)
    return {
        "reply": (
            f"Draft {patched['revision']} now updates {changed}. "
            "Review the card and approve when it matches what you want."
        ),
        "model": "approval_draft",
        "proposals": [patched],
        "interpreter": result.path,
        "interpreterReason": result.reason_code,
        "schemaVersion": result.schema_version,
        "interpreterLatencyMs": result.latency_ms,
        "suggestionSources": suggestion_meta.get("sources", {}),
        "suggestionFallbackReason": suggestion_meta.get("fallbackReason"),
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
