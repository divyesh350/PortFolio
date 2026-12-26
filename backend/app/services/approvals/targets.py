"""Resolve which open draft a chat or voice edit should touch."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import resolve_account_scope
from app.db.models.jarvis import JarvisProposal
from app.services.approval_drafts import as_utc

_FIRST_RE = re.compile(r"\b(?:the )?first(?: one)?\b", re.IGNORECASE)
_TITLE_RE = re.compile(
    r"\b(?:edit|change|update|for)\s+([A-Za-z0-9][A-Za-z0-9 ._-]{1,80})",
    re.IGNORECASE,
)


def draft_title(proposal: JarvisProposal) -> str:
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    after = payload.get("after") if isinstance(payload.get("after"), dict) else {}
    return str(after.get("title") or after.get("name") or proposal.summary or proposal.id)


async def list_session_drafts(db: AsyncSession, session_id: str) -> list[JarvisProposal]:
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
                .order_by(desc(JarvisProposal.createdAt))
            )
        )
        .scalars()
        .all()
    )
    now = datetime.now(UTC)
    eligible: list[JarvisProposal] = []
    for row in rows:
        expires = as_utc(row.expiresAt)
        if expires is None or expires <= now:
            continue
        eligible.append(row)
    return eligible


def resolve_draft_target(
    drafts: list[JarvisProposal],
    prompt: str,
    *,
    focused_id: str | None = None,
    displayed_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Pick one draft or return selectable titles. Never mutate before resolution."""
    if not drafts:
        return {"proposal": None, "choices": []}
    by_id = {row.id: row for row in drafts}
    text = prompt or ""
    titled = []
    for row in drafts:
        title = draft_title(row)
        if title and title.lower() in text.lower():
            titled.append(row)
    if len(titled) == 1:
        return {"proposal": titled[0], "choices": []}
    title_match = _TITLE_RE.search(text)
    if title_match:
        needle = title_match.group(1).strip().lower()
        named = [row for row in drafts if needle in draft_title(row).lower()]
        if len(named) == 1:
            return {"proposal": named[0], "choices": []}
    if focused_id and focused_id in by_id:
        return {"proposal": by_id[focused_id], "choices": []}
    order = [by_id[item] for item in (displayed_ids or []) if item in by_id] or list(drafts)
    if _FIRST_RE.search(text) and order:
        return {"proposal": order[0], "choices": []}
    if len(drafts) == 1:
        return {"proposal": drafts[0], "choices": []}
    return {
        "proposal": None,
        "choices": [{"id": row.id, "title": draft_title(row)} for row in order],
        "question": "Which draft should I edit? " + ", ".join(draft_title(row) for row in order),
    }
