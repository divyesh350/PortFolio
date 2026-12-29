"""
File: agent_v2.py
Description: Scoped JARVIS 2.0 API routes for monotonic SSE replay, durable tasks,
             agents configuration, canonical memory stats, and live connection health.

Responsibilities:
    - GET /events (Last-Event-ID / ?after= monotonic replay + snapshot.required on gap)
    - GET /tasks, GET /tasks/{id}, POST /tasks/{id}/cancel, POST /tasks/{id}/retry
    - GET /agents, POST /agents, PATCH /agents/{id}
    - GET /memory/stats (single canonical scoped counter consumed by Today & Brain)
    - GET /connections (live connection capability summary)

Dependencies:
    - fastapi
    - sqlalchemy[asyncio]
    - app.services.agent_runtime.task_service
    - app.db.models.{jarvis,obsidian,skills_artifacts,workflow}

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import AccountScope, get_redis, owned, resolve_account_scope
from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.skills_artifacts import JarvisSkill
from app.db.models.workflow import DurableTaskRun, JarvisAgentConfig
from app.services.agent_runtime.contracts import TaskSpec, WritePolicy
from app.services.agent_runtime.task_recall import build_progress_snapshot, search_scoped_tasks
from app.services.agent_runtime.task_service import (
    cancel_task,
    create_task_transactionally,
    list_scoped_tasks,
    pause_task,
    replay_events_after,
    rerun_task,
    resume_task,
)
from app.services.feature_flags import agent_runtime_version

router = APIRouter()

_BUILTIN_AGENTS: tuple[dict[str, Any], ...] = (
    {"slug": "lead", "name": "JARVIS", "purpose": "Primary lead assistant and orchestrator."},
    {"slug": "research", "name": "Research", "purpose": "Verified web and local lead research."},
    {"slug": "career", "name": "Career", "purpose": "Resume, job fit scoring, and tracker."},
    {"slug": "business", "name": "Business", "purpose": "Mezudion outreach and lead strategy."},
    {"slug": "developer", "name": "Developer", "purpose": "CI, GitHub, and engineering reviews."},
    {"slug": "life", "name": "Life OS", "purpose": "Tasks, goals, habits, and schedule."},
    {"slug": "learning", "name": "Learning", "purpose": "Structured tutoring and study plans."},
    {"slug": "computer", "name": "Computer", "purpose": "Browser automation with human handoff."},
)


def _serialize_task(task: DurableTaskRun) -> dict[str, Any]:
    snap = build_progress_snapshot(task)
    return {
        "id": task.id,
        "parentRunId": task.parentRunId,
        "conversationId": task.conversationId,
        "agentId": task.agentId or "general",
        "kind": task.kind,
        "title": task.title,
        "state": snap["state"],
        "phase": task.phase,
        "attempt": int(task.attempt or 0),
        "maxAttempts": int(task.maxAttempts or 3),
        "goalVersion": snap["goalVersion"],
        "planRevision": snap["planRevision"],
        "checkpointVersion": snap["checkpointVersion"],
        "completedSteps": snap["completedSteps"],
        "remainingSteps": snap["remainingSteps"],
        "evidenceCount": snap["evidenceCount"],
        "partialAvailable": snap["partialAvailable"],
        "nextRetryAt": snap["nextRetryAt"],
        "resultText": task.lastCheckpointJson.get("reply")
        if task.kind == "specialist.research"
        and task.status == "completed"
        and isinstance(task.lastCheckpointJson, dict)
        else None,
        "resultRef": task.resultRef or task.lastVerifiedArtifactId,
        "errorCode": task.errorCode,
        "errorSummary": task.errorSummary or task.errorMessage,
        "heartbeatAt": task.heartbeatAt.isoformat() if task.heartbeatAt else None,
        "startedAt": task.startedAt.isoformat() if task.startedAt else None,
        "finishedAt": task.finishedAt.isoformat() if task.finishedAt else None,
        "createdAt": task.createdAt.isoformat(),
        "updatedAt": task.updatedAt.isoformat(),
    }


async def compute_canonical_memory_stats(
    db: DatabaseSession, scope: AccountScope
) -> dict[str, Any]:
    """Single scoped aggregate query shared across Today, Brain, and diagnostic APIs (PRD §7.1).

    Reconciles activeFacts == indexedFacts + pendingFacts + failedFacts using the exact same
    eligibility predicate as `rag/backfill.py`, keeping vault chunks separate (no double-count).
    """
    now = datetime.now(UTC)
    eligible_fact_filters = (
        KnowledgeEmbedding.tenantId == scope.tenant_id,
        KnowledgeEmbedding.ownerId == scope.owner_id,
        KnowledgeEmbedding.isActive.is_(True),
        KnowledgeEmbedding.status.in_(("confirmed", "saved", "ready")),
        KnowledgeEmbedding.ingestStatus != "forgotten",
        KnowledgeEmbedding.sourceType.notin_(("obsidian", "obsidian_note", "chat_session")),
        or_(KnowledgeEmbedding.expiresAt.is_(None), KnowledgeEmbedding.expiresAt > now),
    )
    active_facts = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(*eligible_fact_filters)
            )
        ).scalar_one()
        or 0
    )
    indexed_facts = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(
                    *eligible_fact_filters,
                    KnowledgeEmbedding.embedding.is_not(None),
                    KnowledgeEmbedding.embeddingVersion >= 2,
                    KnowledgeEmbedding.embeddingError.is_(None),
                )
            )
        ).scalar_one()
        or 0
    )
    pending_facts = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(
                    *eligible_fact_filters,
                    KnowledgeEmbedding.embeddingError.is_(None),
                    or_(
                        KnowledgeEmbedding.embedding.is_(None),
                        KnowledgeEmbedding.embeddingVersion < 2,
                    ),
                )
            )
        ).scalar_one()
        or 0
    )
    failed_facts = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(
                    *eligible_fact_filters,
                    KnowledgeEmbedding.embeddingError.is_not(None),
                )
            )
        ).scalar_one()
        or 0
    )
    vault_notes = int(
        (
            await db.execute(
                select(func.count(ObsidianNoteIndex.id)).where(*owned(ObsidianNoteIndex, scope))
            )
        ).scalar_one()
        or 0
    )
    vault_chunks = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(ObsidianNoteIndex.chunkCount), 0)).where(
                    *owned(ObsidianNoteIndex, scope)
                )
            )
        ).scalar_one()
        or 0
    )
    user_skills = int(
        (
            await db.execute(
                select(func.count(JarvisSkill.id)).where(
                    *owned(JarvisSkill, scope), JarvisSkill.isSystemTemplate.is_(False)
                )
            )
        ).scalar_one()
        or 0
    )
    builtin_skills = int(
        (
            await db.execute(
                select(func.count(JarvisSkill.id)).where(
                    *owned(JarvisSkill, scope), JarvisSkill.isSystemTemplate.is_(True)
                )
            )
        ).scalar_one()
        or 0
    )
    return {
        "scope": {"tenantId": scope.tenant_id, "ownerId": scope.owner_id},
        "asOf": now.isoformat(),
        "activeFacts": active_facts,
        "indexedFacts": indexed_facts,
        "pendingFacts": pending_facts,
        "failedFacts": failed_facts,
        "knowledgeNodes": active_facts + vault_notes,
        "vaultNotes": vault_notes,
        "vaultChunks": vault_chunks,
        "visibleSkills": {"user": user_skills, "builtin": builtin_skills},
    }


@router.get("/events")
async def replay_scoped_events(
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
    after: int = Query(default=0, ge=0),
    runId: str | None = None,
    follow: bool = False,
) -> StreamingResponse:
    """Replay monotonic scoped events from `Last-Event-ID` or `?after=` via SSE."""
    scope = resolve_account_scope(admin)
    header_cursor = request.headers.get("last-event-id", "").strip()
    try:
        cursor = max(after, int(header_cursor)) if header_cursor else after
    except ValueError:
        cursor = after
    if follow:
        # Release request auth's connection before waiting for additional events.
        await db.rollback()

    async def _gen():
        from app.db.session import apply_rls_scope, get_db_manager

        current = cursor
        gap_emitted_for: int | None = None
        if follow:
            yield "retry: 1500\n\n"
        for tick in range(15 if follow else 1):
            if follow:
                if await request.is_disconnected():
                    return
                maker = get_db_manager().get_active_session_maker()
                async with maker() as reader:
                    await apply_rls_scope(
                        reader, tenant_id=scope.tenant_id, owner_id=scope.owner_id
                    )
                    events, gap = await replay_events_after(
                        reader, scope=scope, after_seq=current, run_id=runId
                    )
            else:
                events, gap = await replay_events_after(
                    db, scope=scope, after_seq=current, run_id=runId
                )
            if gap and gap_emitted_for != current:
                gap_emitted_for = current
                gap_frame = {"type": "snapshot.required", "afterSeq": current}
                yield f"event: snapshot.required\ndata: {json.dumps(gap_frame)}\n\n"
            for ev in events:
                current = ev["seq"]
                yield f"id: {current}\nevent: {ev['type']}\ndata: {json.dumps(ev)}\n\n"
            if follow and tick < 14:
                if not events and tick % 5 == 0:
                    yield ": keep-alive\n\n"
                await asyncio.sleep(0 if len(events) == 200 else 2)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/tasks")
async def list_tasks_v2(
    admin: SignedInAdmin,
    db: DatabaseSession,
    state: str | None = None,
    conversationId: str | None = None,
    q: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    db_status = "completed" if state == "succeeded" else state
    if q and q.strip():
        resolution = await search_scoped_tasks(
            db, scope=scope, query=q.strip(), status=db_status, limit=limit
        )
        return {
            "items": resolution.candidates,
            "total": len(resolution.candidates),
            "outcome": resolution.outcome,
            "runtime": agent_runtime_version(),
        }
    rows = await list_scoped_tasks(
        db, scope=scope, status=db_status, conversation_id=conversationId, limit=limit
    )
    items = [_serialize_task(r) for r in rows]
    return {"items": items, "total": len(items), "runtime": agent_runtime_version()}


@router.post("/tasks/{task_id}/pause")
async def pause_task_v2(task_id: str, admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    redis_client = await get_redis()
    task = await pause_task(db, redis_client, scope=scope, task_id=task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await db.commit()
    return _serialize_task(task)


@router.post("/tasks/{task_id}/resume")
async def resume_task_v2(
    task_id: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
    expectedCheckpointVersion: int | None = None,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    redis_client = await get_redis()
    task, outcome = await resume_task(
        db,
        redis_client,
        scope=scope,
        task_id=task_id,
        expected_checkpoint_version=expectedCheckpointVersion,
    )
    if outcome == "not_found" or task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if outcome in {"conflict", "incompatible_graph", "reconcile_required", "not_resumable"}:
        raise HTTPException(status_code=409, detail=outcome)
    await db.commit()
    return {**_serialize_task(task), "resumeOutcome": outcome}


@router.post("/tasks/{task_id}/rerun")
async def rerun_task_v2(task_id: str, admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    redis_client = await get_redis()
    fresh = await rerun_task(db, scope=scope, task_id=task_id, redis_client=redis_client)
    if fresh is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await db.commit()
    return _serialize_task(fresh)


@router.get("/tasks/{task_id}")
async def get_task_v2(task_id: str, admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    task = (
        await db.execute(
            select(DurableTaskRun).where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    return _serialize_task(task)


@router.post("/tasks/{task_id}/cancel")
async def cancel_task_v2(
    task_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    task = await cancel_task(db, get_redis(request), scope=scope, task_id=task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await db.commit()
    return _serialize_task(task)


@router.post("/tasks/{task_id}/retry")
async def retry_task_v2(
    task_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    original = (
        await db.execute(
            select(DurableTaskRun)
            .with_for_update()
            .where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if original is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if (
        original.status not in {"failed", "cancelled"}
        or not str(original.kind or "").startswith("specialist.")
        or agent_runtime_version() != "v2"
    ):
        raise HTTPException(
            status_code=409, detail="This task cannot be retried by the specialist worker"
        )
    if int(original.attempt or 0) >= int(original.maxAttempts or 3):
        raise HTTPException(status_code=409, detail="Maximum retry attempts reached for this task")
    if not isinstance(original.objectiveJson, dict):
        raise HTTPException(status_code=422, detail="Task has no retryable objective payload")
    spec = TaskSpec.model_validate(original.objectiveJson)
    policy = WritePolicy.model_validate(original.policyJson or {})
    new_task = await create_task_transactionally(
        db,
        scope=scope,
        spec=spec,
        policy=policy,
        conversation_id=original.conversationId,
        parent_run_id=original.parentRunId,
        max_attempts=max(1, original.maxAttempts - max(1, original.attempt)),
        idempotency_key=f"retry:{original.id}:{int(original.attempt or 0) + 1}",
        redis_client=get_redis(request),
    )
    new_task.retryOfId = original.id
    await db.commit()
    return _serialize_task(new_task)


@router.get("/memory/stats")
async def get_memory_stats_v2(admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    return await compute_canonical_memory_stats(db, resolve_account_scope(admin))


class AgentConfigPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=80)
    purpose: str | None = Field(default=None, min_length=1, max_length=500)
    instructions: str | None = Field(default=None, max_length=4000)
    isEnabled: bool | None = None
    expectedVersion: int | None = None


@router.get("/agents")
async def list_agents_v2(admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    custom_rows = (
        (
            await db.execute(
                select(JarvisAgentConfig).where(
                    JarvisAgentConfig.tenantId == scope.tenant_id,
                    JarvisAgentConfig.ownerId == scope.owner_id,
                )
            )
        )
        .scalars()
        .all()
    )
    by_slug = {row.slug: row for row in custom_rows}
    items: list[dict[str, Any]] = []
    for builtin in _BUILTIN_AGENTS:
        override = by_slug.pop(builtin["slug"], None)
        items.append(
            {
                "id": override.id if override else f"builtin:{builtin['slug']}",
                "slug": builtin["slug"],
                "name": override.name if override else builtin["name"],
                "purpose": override.purpose if override else builtin["purpose"],
                "instructions": override.instructions if override else "",
                "isEnabled": override.isEnabled if override else True,
                "isBuiltin": True,
                "version": int(override.version) if override else 1,
            }
        )
    for extra in by_slug.values():
        items.append(
            {
                "id": extra.id,
                "slug": extra.slug,
                "name": extra.name,
                "purpose": extra.purpose,
                "instructions": extra.instructions,
                "isEnabled": extra.isEnabled,
                "isBuiltin": False,
                "version": int(extra.version),
            }
        )
    return {"items": items, "total": len(items), "runtime": agent_runtime_version()}


@router.patch("/agents/{agent_id}")
async def update_agent_v2(
    agent_id: str,
    payload: AgentConfigPatch,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    row = (
        await db.execute(
            select(JarvisAgentConfig).where(
                JarvisAgentConfig.id == agent_id,
                JarvisAgentConfig.tenantId == scope.tenant_id,
                JarvisAgentConfig.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Agent configuration not found")
    if payload.expectedVersion is not None and int(payload.expectedVersion) != int(row.version):
        raise HTTPException(status_code=409, detail="Agent config version mismatch; reload first")
    if payload.name is not None:
        row.name = payload.name
    if payload.purpose is not None:
        row.purpose = payload.purpose
    if payload.instructions is not None:
        row.instructions = payload.instructions
    if payload.isEnabled is not None:
        row.isEnabled = payload.isEnabled
    row.version = int(row.version) + 1
    await db.commit()
    return {"id": row.id, "slug": row.slug, "version": row.version, "isEnabled": row.isEnabled}
