"""
File: task_recall.py
Description: Scoped cross-chat task recall, ambiguity resolution, and truthful progress (AF-15).

Responsibilities:
    - Filter tasks strictly by `(tenant_id, owner_id)` BEFORE ranking so cross-owner rows
      are never leaked or considered.
    - Rank exact ID > conversation pointer > lexical token overlap across title, aliases,
      tags, and objective (canonical DB status always authoritative).
    - Return explicit `ambiguous` outcome with candidates when top matches are close so
      the lead clarifies before mutating/resuming.
    - Build truthful progress snapshots without fabricated percentages or ETAs.

Dependencies:
    - sqlalchemy[asyncio]
    - app.core.utils
    - app.db.models.workflow

Used by:
    - agent_runtime/task_service.py
    - app.api.jarvis_routes.agent_v2
    - tests/agent_v2/test_phase5_durability_and_recall.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.workflow import DurableTaskRun

_STOP_WORDS = frozenset(
    {
        "the",
        "a",
        "an",
        "to",
        "what",
        "happened",
        "status",
        "my",
        "of",
        "is",
        "in",
        "on",
        "it",
        "task",
        "tasks",
        "job",
        "run",
    }
)
_GENERIC_QUERY_TOKENS = frozenset({"research", "study", "analysis", "report", "comparison"})


def _tokens(text: str) -> list[str]:
    raw = [
        t
        for t in re.findall(r"[a-z0-9_-]+", (text or "").lower())
        if len(t) > 1 and t not in _STOP_WORDS
    ]
    # Ignore generic task-type nouns when more specific identifiers (e.g. "crm") are present.
    specific = [t for t in raw if t not in _GENERIC_QUERY_TOKENS]
    return specific or raw


def build_progress_snapshot(task: DurableTaskRun) -> dict[str, Any]:
    """Return canonical, zero-fabrication task progress derived solely from persisted state."""
    ckpt = task.lastCheckpointJson if isinstance(task.lastCheckpointJson, dict) else {}
    completed = list(ckpt.get("completedStepIds") or [])
    remaining = list(ckpt.get("remainingStepIds") or [])
    evidence_refs = list(ckpt.get("evidenceRefs") or [])
    artifact_refs = list(ckpt.get("artifactRefs") or [])
    if task.resultRef and task.resultRef not in artifact_refs:
        artifact_refs.append(task.resultRef)
    state_str = (
        "succeeded"
        if task.status == "completed"
        else task.phase
        if task.status == "paused"
        and task.phase
        in {"waiting_retry", "waiting_input", "waiting_approval", "reconcile_required"}
        else task.status
    )
    return {
        "id": task.id,
        "title": task.title,
        "state": state_str,
        "status": task.status,
        "phase": task.phase,
        "conversationId": task.conversationId,
        "goalVersion": int(getattr(task, "goalVersion", 1) or 1),
        "planRevision": int(getattr(task, "planRevision", 1) or 1),
        "checkpointVersion": int(getattr(task, "checkpointVersion", 0) or 0),
        "graphVersion": getattr(task, "graphVersion", None),
        "completedSteps": completed,
        "remainingSteps": remaining,
        "evidenceCount": len(evidence_refs),
        "evidenceRefs": evidence_refs,
        "artifactRefs": artifact_refs,
        "partialAvailable": bool(ckpt.get("reply") or completed or evidence_refs or artifact_refs),
        "lastVerifiedProgress": ckpt.get("lastVerifiedProgress"),
        "blocker": task.errorCode,
        "errorSummary": task.errorSummary or task.errorMessage,
        "nextRetryAt": task.nextRetryAt.isoformat() if getattr(task, "nextRetryAt", None) else None,
        "heartbeatAt": task.heartbeatAt.isoformat() if task.heartbeatAt else None,
        "updatedAt": task.updatedAt.isoformat() if task.updatedAt else None,
        "createdAt": task.createdAt.isoformat() if task.createdAt else None,
    }


def score_task_candidate(
    task: DurableTaskRun,
    *,
    query: str,
    recent_task_id: str | None = None,
) -> float:
    """Rank an already scope-verified task against a user reference query."""
    q = (query or "").strip().lower()
    if not q:
        return 1.0 if task.id == recent_task_id else 0.1
    if q == task.id.lower() or task.id.lower() in q:
        return 100.0
    score = 0.0
    if recent_task_id and task.id == recent_task_id:
        score += 6.0
    title_low = (task.title or "").lower()
    aliases = [str(a).lower() for a in (getattr(task, "aliasesJson", None) or [])]
    tags = [str(t).lower() for t in (getattr(task, "tagsJson", None) or [])]
    obj_text = str((task.objectiveJson or {}).get("objective") or "").lower()
    hay = " ".join([title_low, *aliases, *tags, obj_text])
    for tok in _tokens(q):
        if tok in title_low:
            score += 5.0
        elif any(tok in a for a in aliases) or any(tok in t for t in tags):
            score += 4.0
        elif tok in hay:
            score += 1.5
    return score


@dataclass(slots=True)
class TaskResolution:
    """Result of resolving a natural-language task reference inside one account scope."""

    outcome: Literal["unique", "ambiguous", "not_found"]
    task: dict[str, Any] | None = None
    candidates: list[dict[str, Any]] = field(default_factory=list)


def resolve_from_candidates(
    tasks: list[DurableTaskRun],
    *,
    query: str,
    recent_task_id: str | None = None,
    ambiguity_margin: float = 2.0,
    limit: int = 5,
) -> TaskResolution:
    """Resolve one unique task or flag ambiguity when top two matches are close."""
    scored: list[tuple[float, DurableTaskRun]] = []
    for task in tasks:
        sc = score_task_candidate(task, query=query, recent_task_id=recent_task_id)
        if sc > 0:
            scored.append((sc, task))
    if not scored:
        return TaskResolution(outcome="not_found")
    scored.sort(
        key=lambda pair: (
            -pair[0],
            -(pair[1].createdAt.timestamp() if pair[1].createdAt else 0.0),
        )
    )
    top_score, top_task = scored[0]
    if len(scored) >= 2 and top_score < 100.0 and (top_score - scored[1][0]) < ambiguity_margin:
        return TaskResolution(
            outcome="ambiguous",
            candidates=[build_progress_snapshot(t) for _, t in scored[:limit]],
        )
    return TaskResolution(
        outcome="unique",
        task=build_progress_snapshot(top_task),
        candidates=[build_progress_snapshot(t) for _, t in scored[:limit]],
    )


async def search_scoped_tasks(
    db: AsyncSession,
    *,
    scope: AccountScope,
    query: str = "",
    status: str | None = None,
    recent_task_id: str | None = None,
    limit: int = 12,
) -> TaskResolution:
    """Load strictly owner+tenant-scoped tasks across chats and resolve reference."""
    stmt = select(DurableTaskRun).where(
        DurableTaskRun.tenantId == scope.tenant_id,
        DurableTaskRun.ownerId == scope.owner_id,
    )
    if status:
        stmt = stmt.where(DurableTaskRun.status == status)
    rows = list(
        (await db.execute(stmt.order_by(desc(DurableTaskRun.updatedAt)).limit(100))).scalars().all()
    )
    return resolve_from_candidates(
        rows, query=query, recent_task_id=recent_task_id, limit=max(1, min(25, limit))
    )
