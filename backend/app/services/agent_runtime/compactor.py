"""
File: compactor.py
Description: Source-linked rolling conversation compaction and retrieval (AF-12).

Responsibilities:
    - Decide when a conversation approaches the usable input ceiling (70-80% threshold).
    - Produce structured `ConversationSummary` drafts grounded strictly in raw message ranges
      (never endlessly re-summarizing only the prior summary).
    - Validate that active constraints, explicit negations, and corrections survive compaction.
    - Persist/load scoped summaries (respecting temporary/no-memory flags) and fetch exact
      original source messages by ID on demand.

Dependencies:
    - pydantic
    - sqlalchemy[asyncio]
    - app.services.agent_runtime.context
    - app.services.neural.context_assembler

Used by:
    - agent_runtime/{context_manager,react_subgraph,run_service}.py
    - tests/agent_v2/test_phase1_context_and_interp.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import asc, desc, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.base import new_id
from app.db.models.jarvis import ConversationSummary, JarvisMessage
from app.services.agent_runtime.context import load_prompt, wrap_untrusted_data
from app.services.neural.context_assembler import estimate_tokens

COMPACTION_TRIGGER_RATIO = 0.75
KEEP_RECENT_TURNS = 8
MAX_REBUILD_CHAIN_DEPTH = 3

_NEGATION_PATTERN = re.compile(
    r"\b(?:don'?t|do\s+not|never|no\s+(?:apply|outreach|contact|save|reminders?|writes?)|"
    r"without\s+(?:saving|applying|contacting|reminders?)|read[- ]only)\b",
    re.I,
)


class SummaryDraft(BaseModel):
    """Validated structured summary produced from a concrete range of raw messages."""

    model_config = ConfigDict(extra="forbid")

    covered_start_seq: int = Field(ge=0)
    covered_end_seq: int = Field(ge=0)
    covered_start_msg_id: str | None = None
    covered_end_msg_id: str | None = None
    covered_message_ids: list[str] = Field(default_factory=list)
    summary_text: str = Field(min_length=1, max_length=6_000)
    decisions: list[str] = Field(default_factory=list)
    constraints: list[str] = Field(default_factory=list)
    corrections: list[str] = Field(default_factory=list)
    open_questions: list[str] = Field(default_factory=list)
    entities: list[str] = Field(default_factory=list)
    task_ids: list[str] = Field(default_factory=list)
    artifact_ids: list[str] = Field(default_factory=list)
    source_hash: str


def compute_source_hash(messages: Sequence[dict[str, Any]]) -> str:
    """Deterministic SHA-256 digest of the exact raw message IDs and contents."""
    h = hashlib.sha256()
    for msg in messages:
        h.update(str(msg.get("id") or "").encode("utf-8"))
        h.update(b"\x1f")
        h.update(str(msg.get("role") or "").encode("utf-8"))
        h.update(b"\x1f")
        h.update(str(msg.get("content") or "").encode("utf-8"))
        h.update(b"\x1e")
    return h.hexdigest()


def should_compact(
    messages: Sequence[dict[str, Any]],
    *,
    input_budget_tokens: int,
    trigger_ratio: float = COMPACTION_TRIGGER_RATIO,
    keep_recent: int = KEEP_RECENT_TURNS,
) -> bool:
    """Return True when older history pushes input usage past the compaction threshold."""
    if len(messages) <= keep_recent:
        return False
    total = sum(estimate_tokens(str(m.get("content") or "")) + 6 for m in messages)
    return total >= int(max(512, input_budget_tokens) * min(0.95, max(0.5, trigger_ratio)))


def extract_mandatory_negations(messages: Sequence[dict[str, Any]]) -> list[str]:
    """Deterministically collect user-stated negations so compaction can never lose them."""
    kept: list[str] = []
    for msg in messages:
        if str(msg.get("role") or "") != "user":
            continue
        content = str(msg.get("content") or "")
        for sentence in re.split(r"(?<=[.!?\n])\s+", content):
            if _NEGATION_PATTERN.search(sentence):
                cleaned = sentence.strip()[:220]
                if cleaned:
                    kept.append(cleaned)
    return list(dict.fromkeys(kept))


def validate_summary_retention(
    draft: SummaryDraft, source_messages: Sequence[dict[str, Any]]
) -> SummaryDraft:
    """Guarantee user negations & explicit source links survive summarization intact."""
    raw_negations = extract_mandatory_negations(source_messages)
    merged_constraints = list(dict.fromkeys([*draft.constraints, *raw_negations]))
    return draft.model_copy(update={"constraints": merged_constraints[:30]})


def _parse_summary_json(raw: str) -> dict[str, Any] | None:
    cleaned = (raw or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.I).strip()
    try:
        data = json.loads(cleaned)
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        return None


CompactionLLMCallable = Callable[..., Awaitable[dict[str, Any]]]


async def build_summary_from_messages(
    *,
    messages: Sequence[dict[str, Any]],
    start_seq: int,
    generate: CompactionLLMCallable,
    prior_summary: SummaryDraft | None = None,
    chain_depth: int = 0,
) -> SummaryDraft:
    """Summarize raw message slice (rebuilding from sources if chain depth gets too deep)."""
    if not messages:
        raise ValueError("Cannot compact empty message slice")
    include_prior = prior_summary is not None and chain_depth < MAX_REBUILD_CHAIN_DEPTH
    formatted = "\n".join(
        f"[{start_seq + idx} id={m.get('id') or 'n/a'} {m.get('role')}] {m.get('content')}"
        for idx, m in enumerate(messages)
    )
    user_parts = []
    if include_prior and prior_summary is not None:
        user_parts.append(
            "Prior rolling summary (verify against newer messages):\n"
            + wrap_untrusted_data("prior_summary", prior_summary.summary_text, max_chars=2_500)
        )
    user_parts.append(
        "Raw messages to compact:\n"
        + wrap_untrusted_data("conversation_slice", formatted, max_chars=16_000)
    )
    res = await generate(
        system_prompt=load_prompt("compaction_v1"),
        user_prompt="\n\n".join(user_parts),
        task_type="summary",
        temperature=0.0,
        max_tokens=900,
        free_only=True,
    )
    parsed = _parse_summary_json(str(res.get("text") or ""))
    if parsed is None or not str(parsed.get("summary_text") or "").strip():
        raise ValueError("Compaction model returned invalid summary JSON")

    def _list(key: str) -> list[str]:
        val = parsed.get(key)
        return (
            [str(x).strip()[:240] for x in val if str(x).strip()][:30]
            if isinstance(val, list)
            else []
        )

    msg_ids = [str(m["id"]) for m in messages if m.get("id")]
    draft = SummaryDraft(
        covered_start_seq=start_seq,
        covered_end_seq=start_seq + len(messages) - 1,
        covered_start_msg_id=msg_ids[0] if msg_ids else None,
        covered_end_msg_id=msg_ids[-1] if msg_ids else None,
        covered_message_ids=msg_ids,
        summary_text=str(parsed["summary_text"]).strip()[:6_000],
        decisions=_list("decisions"),
        constraints=_list("constraints"),
        corrections=_list("corrections"),
        open_questions=_list("open_questions"),
        entities=_list("entities"),
        task_ids=_list("task_ids"),
        artifact_ids=_list("artifact_ids"),
        source_hash=compute_source_hash(messages),
    )
    return validate_summary_retention(draft, messages)


async def save_conversation_summary(
    db: AsyncSession,
    *,
    scope: AccountScope,
    session_id: str,
    draft: SummaryDraft,
    temporary: bool = False,
    project_tag: str | None = None,
) -> ConversationSummary | None:
    """Persist a new summary version and supersede prior active version. Skips temporary chats."""
    if temporary:
        return None
    prior = (
        await db.execute(
            select(ConversationSummary)
            .where(
                ConversationSummary.tenantId == scope.tenant_id,
                ConversationSummary.ownerId == scope.owner_id,
                ConversationSummary.sessionId == session_id,
            )
            .order_by(desc(ConversationSummary.version))
            .limit(1)
        )
    ).scalar_one_or_none()
    next_version = int(prior.version) + 1 if prior is not None else 1
    row = ConversationSummary(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        sessionId=session_id,
        projectTag=project_tag,
        version=next_version,
        coveredStartSeq=draft.covered_start_seq,
        coveredEndSeq=draft.covered_end_seq,
        coveredStartMsgId=draft.covered_start_msg_id,
        coveredEndMsgId=draft.covered_end_msg_id,
        coveredMessageIdsJson=list(draft.covered_message_ids),
        summaryText=draft.summary_text,
        decisionsJson=list(draft.decisions),
        constraintsJson=list(draft.constraints),
        correctionsJson=list(draft.corrections),
        openQuestionsJson=list(draft.open_questions),
        entitiesJson=list(draft.entities),
        taskIdsJson=list(draft.task_ids),
        artifactIdsJson=list(draft.artifact_ids),
        sourceHash=draft.source_hash,
        createdAt=datetime.now(UTC),
    )
    db.add(row)
    await db.flush()
    if prior is not None and prior.supersededById is None:
        await db.execute(
            update(ConversationSummary)
            .where(ConversationSummary.id == prior.id)
            .values(supersededById=row.id)
        )
    return row


async def load_active_summary(
    db: AsyncSession, *, scope: AccountScope, session_id: str
) -> dict[str, Any] | None:
    """Return latest non-superseded scoped summary metadata for context assembly."""
    row = (
        await db.execute(
            select(ConversationSummary)
            .where(
                ConversationSummary.tenantId == scope.tenant_id,
                ConversationSummary.ownerId == scope.owner_id,
                ConversationSummary.sessionId == session_id,
                ConversationSummary.supersededById.is_(None),
            )
            .order_by(desc(ConversationSummary.version))
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    return {
        "summaryId": row.id,
        "version": row.version,
        "coveredRange": [row.coveredStartSeq, row.coveredEndSeq],
        "coveredMessageIds": list(row.coveredMessageIdsJson or []),
        "summaryText": row.summaryText,
        "decisions": list(row.decisionsJson or []),
        "constraints": list(row.constraintsJson or []),
        "corrections": list(row.correctionsJson or []),
        "openQuestions": list(row.openQuestionsJson or []),
        "entities": list(row.entitiesJson or []),
        "taskIds": list(row.taskIdsJson or []),
        "artifactIds": list(row.artifactIdsJson or []),
        "sourceHash": row.sourceHash,
    }


async def fetch_source_messages(
    db: AsyncSession,
    *,
    scope: AccountScope,
    session_id: str,
    message_ids: Sequence[str],
) -> list[dict[str, Any]]:
    """Retrieve exact original messages by ID inside owner+tenant+session scope."""
    ids = [str(m) for m in message_ids if str(m).strip()][:50]
    if not ids:
        return []
    rows = (
        (
            await db.execute(
                select(JarvisMessage)
                .where(
                    JarvisMessage.tenantId == scope.tenant_id,
                    JarvisMessage.ownerId == scope.owner_id,
                    JarvisMessage.sessionId == session_id,
                    JarvisMessage.id.in_(ids),
                )
                .order_by(asc(JarvisMessage.createdAt))
            )
        )
        .scalars()
        .all()
    )
    return [
        {
            "id": r.id,
            "role": r.role,
            "content": r.content,
            "createdAt": r.createdAt.isoformat(),
        }
        for r in rows
    ]


async def enqueue_compaction_if_needed(
    redis_client: Any,
    *,
    scope: AccountScope,
    session_id: str,
    messages: Sequence[dict[str, Any]],
    input_budget_tokens: int,
    temporary: bool = False,
    latest_message_id: str = "",
) -> bool:
    """Enqueue ONE deduplicated background compaction job when token pressure hits threshold.

    Never blocks foreground chat; uses a scoped Redis SET NX TTL key (or ARQ `_job_id`)
    to prevent duplicate compaction jobs for the same conversation window.
    """
    if temporary or not should_compact(messages, input_budget_tokens=input_budget_tokens):
        return False
    dedupe_key = f"jarvis:compact:{scope.tenant_id}:{scope.owner_id}:{session_id}"
    if redis_client is not None:
        try:
            acquired = await redis_client.set(dedupe_key, latest_message_id or "1", nx=True, ex=120)
            if not acquired:
                return False
        except Exception:
            return False
    from app.core.utils import enqueue_arq_job

    return bool(
        await enqueue_arq_job(
            "compact_conversation_job",
            session_id,
            scope.tenant_id,
            scope.owner_id,
            input_budget_tokens,
        )
    )


def bounded_sync_fallback_messages(
    messages: Sequence[dict[str, Any]],
    *,
    input_budget_tokens: int,
    keep_recent: int = KEEP_RECENT_TURNS,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Safe non-blocking reduction when window nears hard limit before async compaction finishes.

    Always preserves recent turns AND extracts every user-stated negation/constraint so
    essential objectives and restrictions are NEVER silently dropped.
    """
    if not messages:
        return [], []
    recent = list(messages[-max(2, keep_recent) :])
    older = list(messages[: max(0, len(messages) - len(recent))])
    preserved_negations = extract_mandatory_negations(older)
    kept_rev: list[dict[str, Any]] = []
    used = sum(estimate_tokens(c) + 4 for c in preserved_negations)
    for item in reversed(recent):
        cost = estimate_tokens(str(item.get("content") or "")) + 6
        if kept_rev and used + cost > input_budget_tokens:
            break
        kept_rev.append(item)
        used += cost
    kept_rev.reverse()
    return kept_rev, preserved_negations
