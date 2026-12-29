"""
File: task_service.py
Description: Durable task lifecycle, transactional outbox, leases, cancellation, retries,
             and monotonic scoped SSE event journal for JARVIS 2.0 (PRD §8).

Responsibilities:
    - Atomically create `DurableTaskRun` + `JarvisOutboxEvent` + `JarvisEventJournal` row.
    - Claim tasks via compare-and-set lease with monotonic `fenceToken` and attempt cap.
    - Emit heartbeat updates, cooperative Redis cancel flags, transitive dependency cancels,
      and stale-lease sweeping so no task remains stuck `running` indefinitely (AUD-08).
    - Replay monotonic scoped events after `Last-Event-ID` and signal `snapshot.required` on gap.

Dependencies:
    - sqlalchemy[asyncio]
    - app.core.utils
    - app.db.models.workflow

Used by:
    - agent_runtime/{run_service,graph}.py
    - app.browser.worker
    - app.api.jarvis_routes.runs

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import asc, desc, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, scope_redis_key
from app.db.models.base import new_id
from app.db.models.workflow import DurableTaskRun, JarvisEventJournal, JarvisOutboxEvent
from app.services.agent_runtime.contracts import (
    RuntimeEventType,
    TaskSpec,
    WritePolicy,
)

logger = logging.getLogger(__name__)
LIVE_EVENTS_CHANNEL = "jarvis:live:events"
DEFAULT_LEASE_SECONDS = 60
DEFAULT_STALE_SECONDS = 120
DEFAULT_MAX_ATTEMPTS = 3


def stable_task_key(parent_run_id: str | None, spec: TaskSpec) -> str:
    """Compute a deterministic idempotency key for delegating a specialist task."""
    raw = json.dumps(
        {
            "parent": parent_run_id or "",
            "title": spec.title.strip(),
            "objective": spec.objective.strip(),
            "role": spec.agent_role,
            "deliverable": spec.deliverable.strip(),
        },
        sort_keys=True,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:48]


def cancel_key_for(scope: AccountScope, task_id: str) -> str:
    """Return scoped Redis key used for cooperative in-flight task cancellation."""
    return scope_redis_key(scope, f"task:cancel:{task_id}")


async def emit_journal_event(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    event_type: RuntimeEventType | str,
    run_id: str | None = None,
    task_id: str | None = None,
    conversation_id: str | None = None,
    data: dict[str, Any] | None = None,
    publish: bool = True,
) -> JarvisEventJournal:
    """Persist a monotonic scoped event in Postgres and fan out live via Redis."""
    evt_type = event_type.value if isinstance(event_type, RuntimeEventType) else str(event_type)
    entry = JarvisEventJournal(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        runId=run_id,
        taskId=task_id,
        conversationId=conversation_id,
        eventType=evt_type,
        payloadJson=dict(data or {}),
        occurredAt=datetime.now(UTC),
    )
    db.add(entry)
    await db.flush()
    if publish and redis_client is not None:
        frame = {
            "eventId": entry.id,
            "seq": int(entry.seq or 0),
            "type": evt_type,
            "kind": "task_update" if evt_type.startswith("task.") else evt_type,
            "tenantId": scope.tenant_id,
            "ownerId": scope.owner_id,
            "runId": run_id,
            "taskId": task_id,
            "conversationId": conversation_id,
            "occurredAt": entry.occurredAt.isoformat(),
            "data": dict(data or {}),
        }
        try:
            await redis_client.publish(LIVE_EVENTS_CHANNEL, json.dumps(frame, default=str))
        except Exception as exc:
            logger.warning("Redis event publish skipped: %s", type(exc).__name__)
    return entry


async def replay_events_after(
    db: AsyncSession,
    *,
    scope: AccountScope,
    after_seq: int,
    run_id: str | None = None,
    limit: int = 200,
) -> tuple[list[dict[str, Any]], bool]:
    """Replay monotonic scoped events after `after_seq`.

    Returns `(events, gap_detected)`. When retention has pruned events past `after_seq`,
    callers emit `snapshot.required` so clients reconcile canonical state safely.
    """
    gap_detected = False
    if after_seq > 0:
        min_seq_row = await db.execute(
            select(JarvisEventJournal.seq)
            .where(
                JarvisEventJournal.tenantId == scope.tenant_id,
                JarvisEventJournal.ownerId == scope.owner_id,
            )
            .order_by(asc(JarvisEventJournal.seq))
            .limit(1)
        )
        oldest = min_seq_row.scalar_one_or_none()
        if oldest is not None and int(oldest) > after_seq + 1:
            gap_detected = True

    stmt = select(JarvisEventJournal).where(
        JarvisEventJournal.tenantId == scope.tenant_id,
        JarvisEventJournal.ownerId == scope.owner_id,
        JarvisEventJournal.seq > after_seq,
    )
    if run_id is not None:
        stmt = stmt.where(JarvisEventJournal.runId == run_id)
    rows = (
        (await db.execute(stmt.order_by(asc(JarvisEventJournal.seq)).limit(limit))).scalars().all()
    )
    payload = [
        {
            "eventId": r.id,
            "seq": int(r.seq),
            "type": r.eventType,
            "runId": r.runId,
            "taskId": r.taskId,
            "conversationId": r.conversationId,
            "occurredAt": r.occurredAt.isoformat(),
            "data": r.payloadJson or {},
        }
        for r in rows
    ]
    return payload, gap_detected


async def create_task_transactionally(
    db: AsyncSession,
    *,
    scope: AccountScope,
    spec: TaskSpec,
    policy: WritePolicy,
    conversation_id: str | None = None,
    parent_run_id: str | None = None,
    idempotency_key: str | None = None,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    redis_client: Redis | None = None,
) -> DurableTaskRun:
    """Idempotently insert `DurableTaskRun`, `JarvisOutboxEvent`, and `task.created` event."""
    key = idempotency_key or stable_task_key(parent_run_id, spec)
    existing = (
        await db.execute(
            select(DurableTaskRun).where(
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
                DurableTaskRun.idempotencyKey == key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing

    now = datetime.now(UTC)
    task = DurableTaskRun(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        sessionId=conversation_id,
        conversationId=conversation_id,
        parentRunId=parent_run_id,
        agentId=spec.agent_role,
        kind=f"specialist.{spec.agent_role}",
        title=spec.title,
        objectiveJson=spec.model_dump(mode="json"),
        policyJson=policy.model_dump(mode="json"),
        idempotencyKey=key,
        status="queued",
        phase="queued",
        attempt=0,
        maxAttempts=max(1, min(10, int(max_attempts))),
        createdAt=now,
        updatedAt=now,
    )
    outbox = JarvisOutboxEvent(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        aggregateType="durable_task",
        aggregateId=task.id,
        jobName="run_specialist_graph_job",
        payloadJson={"taskId": task.id, "tenantId": scope.tenant_id, "ownerId": scope.owner_id},
        idempotencyKey=f"outbox:{scope.tenant_id}:{scope.owner_id}:{key}",
        status="pending",
        availableAt=now,
    )
    try:
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                db.add(task)
                await db.flush()
                db.add(outbox)
                await db.flush()
        else:
            db.add(task)
            await db.flush()
            db.add(outbox)
    except IntegrityError:
        existing_after = (
            await db.execute(
                select(DurableTaskRun).where(
                    DurableTaskRun.tenantId == scope.tenant_id,
                    DurableTaskRun.ownerId == scope.owner_id,
                    DurableTaskRun.idempotencyKey == key,
                )
            )
        ).scalar_one_or_none()
        if existing_after is not None:
            return existing_after
        raise
    await emit_journal_event(
        db,
        redis_client,
        scope=scope,
        event_type=RuntimeEventType.TASK_CREATED,
        run_id=parent_run_id or task.id,
        task_id=task.id,
        conversation_id=conversation_id,
        data={"state": "queued", "title": task.title, "agentRole": spec.agent_role},
        publish=False,
    )
    return task


async def claim_task(
    db: AsyncSession,
    *,
    task_id: str,
    lease_owner: str,
    scope: AccountScope,
    lease_seconds: int = DEFAULT_LEASE_SECONDS,
) -> DurableTaskRun | None:
    """Atomically claim a queued or expired-lease specialist task via compare-and-set."""
    now = datetime.now(UTC)
    expires = now + timedelta(seconds=max(15, lease_seconds))
    stmt = (
        update(DurableTaskRun)
        .where(
            DurableTaskRun.id == task_id,
            DurableTaskRun.tenantId == scope.tenant_id,
            DurableTaskRun.ownerId == scope.owner_id,
            DurableTaskRun.kind.like("specialist.%"),
            DurableTaskRun.attempt < DurableTaskRun.maxAttempts,
            DurableTaskRun.status.in_(("queued", "running")),
            DurableTaskRun.cancelRequestedAt.is_(None),
            (
                DurableTaskRun.leaseExpiresAt.is_(None)
                | (DurableTaskRun.leaseExpiresAt < func.now())
            ),
        )
        .values(
            status="running",
            phase="running",
            leaseOwner=lease_owner,
            leaseExpiresAt=expires,
            heartbeatAt=now,
            startedAt=now,
            attempt=DurableTaskRun.attempt + 1,
            fenceToken=DurableTaskRun.fenceToken + 1,
            updatedAt=now,
        )
        .returning(DurableTaskRun)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def heartbeat_task(
    db: AsyncSession,
    *,
    task_id: str,
    lease_owner: str,
    scope: AccountScope,
    fence_token: int | None = None,
    lease_seconds: int = DEFAULT_LEASE_SECONDS,
) -> bool:
    """Extend an active worker lease while honoring ownership and fenceToken fencing."""
    now = datetime.now(UTC)
    clauses = [
        DurableTaskRun.id == task_id,
        DurableTaskRun.tenantId == scope.tenant_id,
        DurableTaskRun.ownerId == scope.owner_id,
        DurableTaskRun.kind.like("specialist.%"),
        DurableTaskRun.status == "running",
        DurableTaskRun.leaseOwner == lease_owner,
        DurableTaskRun.leaseExpiresAt > func.now(),
        DurableTaskRun.cancelRequestedAt.is_(None),
    ]
    if fence_token is not None:
        clauses.append(DurableTaskRun.fenceToken == fence_token)
    res = await db.execute(
        update(DurableTaskRun)
        .where(*clauses)
        .values(
            heartbeatAt=now,
            leaseExpiresAt=now + timedelta(seconds=max(15, lease_seconds)),
            updatedAt=now,
        )
    )
    return (res.rowcount or 0) > 0


async def release_lease_on_shutdown(
    db: AsyncSession,
    *,
    task_id: str,
    lease_owner: str,
    fence_token: int | None,
    scope: AccountScope,
) -> bool:
    """Atomically release a lease back to queued on graceful worker SIGTERM."""
    now = datetime.now(UTC)
    clauses = [
        DurableTaskRun.id == task_id,
        DurableTaskRun.tenantId == scope.tenant_id,
        DurableTaskRun.ownerId == scope.owner_id,
        DurableTaskRun.status == "running",
        DurableTaskRun.leaseOwner == lease_owner,
        DurableTaskRun.cancelRequestedAt.is_(None),
    ]
    if fence_token is not None:
        clauses.append(DurableTaskRun.fenceToken == fence_token)
    res = await db.execute(
        update(DurableTaskRun)
        .where(*clauses)
        .values(
            status="queued",
            phase="retry_scheduled",
            leaseOwner=None,
            leaseExpiresAt=None,
            updatedAt=now,
        )
    )
    return (res.rowcount or 0) > 0


async def cancel_task(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    task_id: str,
) -> DurableTaskRun | None:
    """Request cooperative cancellation and persist terminal state for non-running tasks."""
    task = (
        await db.execute(
            select(DurableTaskRun)
            .with_for_update()
            .execution_options(populate_existing=True)
            .where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if task is None:
        return None
    if task.status in {"completed", "failed", "cancelled", "partial", "superseded"}:
        return task

    now = datetime.now(UTC)
    task.leaseOwner = task.leaseExpiresAt = None
    task.cancelRequestedAt = now
    task.status = "cancelled"
    task.phase = "cancelled"
    task.finishedAt = now
    task.updatedAt = now
    if redis_client is not None:
        try:
            await redis_client.set(cancel_key_for(scope, task.id), "1", ex=3600)
        except Exception as exc:
            logger.warning("Cancel key write failed: %s", type(exc).__name__)
    await emit_journal_event(
        db,
        redis_client,
        scope=scope,
        event_type=RuntimeEventType.TASK_CANCELLED,
        run_id=task.parentRunId or task.id,
        task_id=task.id,
        conversation_id=task.conversationId,
        data={"state": "cancelled", "title": task.title},
    )
    # Cascade cooperatively to active child tasks spawned under this run.
    children = (
        (
            await db.execute(
                select(DurableTaskRun).where(
                    DurableTaskRun.parentRunId == task.id,
                    DurableTaskRun.tenantId == scope.tenant_id,
                    DurableTaskRun.ownerId == scope.owner_id,
                    DurableTaskRun.status.in_(("queued", "running")),
                )
            )
        )
        .scalars()
        .all()
    )
    for child in children:
        if child.id != task.id:
            await cancel_task(db, redis_client, scope=scope, task_id=child.id)
    return task


async def is_task_cancelled(
    redis_client: Redis | None,
    scope: AccountScope,
    task_id: str,
) -> bool:
    """Check scoped cooperative cancel signal before each worker graph step."""
    if redis_client is None:
        return False
    try:
        return await redis_client.get(cancel_key_for(scope, task_id)) in ("1", b"1")
    except Exception:
        return False


async def sweep_stale_tasks(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    stale_after_seconds: int = DEFAULT_STALE_SECONDS,
) -> int:
    """Fail or requeue tasks whose worker heartbeat/lease expired (no indefinite RUNNING)."""
    cutoff = datetime.now(UTC) - timedelta(seconds=max(30, stale_after_seconds))
    rows = (
        (
            await db.execute(
                select(DurableTaskRun).where(
                    DurableTaskRun.tenantId == scope.tenant_id,
                    DurableTaskRun.ownerId == scope.owner_id,
                    DurableTaskRun.status == "running",
                    (
                        (
                            DurableTaskRun.leaseExpiresAt.is_not(None)
                            & (DurableTaskRun.leaseExpiresAt < cutoff)
                        )
                        | (
                            DurableTaskRun.leaseExpiresAt.is_(None)
                            & (DurableTaskRun.updatedAt < cutoff)
                        )
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    now = datetime.now(UTC)
    for task in rows:
        if task.attempt < task.maxAttempts and not task.cancelRequestedAt:
            task.status = "queued"
            task.phase = "retry_scheduled"
            task.leaseOwner = None
            task.leaseExpiresAt = None
            evt = RuntimeEventType.TASK_UPDATED
            msg = "Worker lease expired; task requeued."
        else:
            task.status = "failed"
            task.phase = "stale"
            task.errorCode = "STALE_LEASE"
            task.errorSummary = "Worker heartbeat stopped before completion."
            task.finishedAt = now
            evt = RuntimeEventType.TASK_FAILED
            msg = task.errorSummary
        task.updatedAt = now
        await emit_journal_event(
            db,
            redis_client,
            scope=scope,
            event_type=evt,
            run_id=task.parentRunId or task.id,
            task_id=task.id,
            conversation_id=task.conversationId,
            data={"state": task.status, "message": msg, "errorCode": task.errorCode},
        )
    return len(rows)


async def list_scoped_tasks(
    db: AsyncSession,
    *,
    scope: AccountScope,
    status: str | None = None,
    conversation_id: str | None = None,
    limit: int = 50,
) -> list[DurableTaskRun]:
    """Return scoped tasks ordered newest-first."""
    stmt = select(DurableTaskRun).where(
        DurableTaskRun.tenantId == scope.tenant_id,
        DurableTaskRun.ownerId == scope.owner_id,
    )
    if status:
        stmt = stmt.where(DurableTaskRun.status == status)
    if conversation_id:
        stmt = stmt.where(DurableTaskRun.conversationId == conversation_id)
    return list(
        (await db.execute(stmt.order_by(desc(DurableTaskRun.createdAt)).limit(limit)))
        .scalars()
        .all()
    )


def compute_retry_delay_seconds(
    attempt: int,
    *,
    retry_after_seconds: float | None = None,
    base_seconds: float = 15.0,
    cap_seconds: float = 900.0,
    jitter_ratio: float = 0.0,
) -> float:
    """Compute bounded retry delay honoring provider Retry-After when supplied (AF-14)."""
    if retry_after_seconds is not None and retry_after_seconds > 0:
        return min(cap_seconds, max(1.0, float(retry_after_seconds)))
    exp = min(cap_seconds, base_seconds * (2 ** max(0, int(attempt) - 1)))
    if jitter_ratio > 0:
        import random

        exp = min(cap_seconds, exp * (1.0 + random.uniform(-jitter_ratio, jitter_ratio)))
    return max(1.0, exp)


async def pause_task(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    task_id: str,
    reason: str = "paused_user",
) -> DurableTaskRun | None:
    """Pause an active or queued task at the next durable boundary without discarding checkpoints."""
    task = (
        await db.execute(
            select(DurableTaskRun)
            .where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if task is None or task.status in {"completed", "failed", "cancelled", "superseded"}:
        return task
    task.status = "paused"
    task.phase = reason[:64]
    task.leaseOwner = task.leaseExpiresAt = None
    task.updatedAt = datetime.now(UTC)
    if redis_client is not None:
        with contextlib.suppress(Exception):
            await redis_client.set(cancel_key_for(scope, task.id), "1", ex=120)
    await emit_journal_event(
        db,
        redis_client,
        scope=scope,
        event_type=RuntimeEventType.TASK_UPDATED,
        run_id=task.parentRunId or task.id,
        task_id=task.id,
        conversation_id=task.conversationId,
        data={"state": "paused", "phase": task.phase, "checkpointVersion": task.checkpointVersion},
    )
    return task


async def resume_task(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    task_id: str,
    expected_checkpoint_version: int | None = None,
    supported_graph_version: str | None = None,
) -> tuple[DurableTaskRun | None, str]:
    """Idempotently resume the SAME logical task from its valid durable checkpoint (AF-13/15).

    Returns `(task, status_code)` where `status_code` is one of:
    `'resumed' | 'already_queued' | 'not_found' | 'conflict' | 'incompatible_graph' |
     'reconcile_required' | 'not_resumable'`.
    """
    task = (
        await db.execute(
            select(DurableTaskRun)
            .where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if task is None:
        return None, "not_found"
    if task.status in {"queued", "running"}:
        # Idempotent duplicate resume returns existing queued/running run without double-enqueue.
        return task, "already_queued"
    if task.phase == "reconcile_required":
        return task, "reconcile_required"
    if task.status not in {"paused", "partial"}:
        return task, "not_resumable"
    if expected_checkpoint_version is not None and int(
        getattr(task, "checkpointVersion", 0) or 0
    ) != int(expected_checkpoint_version):
        return task, "conflict"
    if (
        supported_graph_version is not None
        and getattr(task, "graphVersion", None)
        and task.graphVersion != supported_graph_version
    ):
        return task, "incompatible_graph"

    now = datetime.now(UTC)
    task.status = "queued"
    task.phase = "resume_queued"
    task.nextRetryAt = None
    task.errorCode = None
    task.errorSummary = None
    task.leaseOwner = task.leaseExpiresAt = None
    task.updatedAt = now
    outbox = JarvisOutboxEvent(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        aggregateType="durable_task",
        aggregateId=task.id,
        jobName="run_specialist_graph_job",
        payloadJson={
            "taskId": task.id,
            "tenantId": scope.tenant_id,
            "ownerId": scope.owner_id,
            "resume": True,
        },
        idempotencyKey=f"outbox:resume:{scope.tenant_id}:{scope.owner_id}:{task.id}:{task.checkpointVersion}:{task.attempt}",
        status="pending",
        availableAt=now,
    )
    db.add(outbox)
    await db.flush()
    if redis_client is not None:
        with contextlib.suppress(Exception):
            await redis_client.delete(cancel_key_for(scope, task.id))
    await emit_journal_event(
        db,
        redis_client,
        scope=scope,
        event_type=RuntimeEventType.TASK_UPDATED,
        run_id=task.parentRunId or task.id,
        task_id=task.id,
        conversation_id=task.conversationId,
        data={
            "state": "queued",
            "phase": "resume_queued",
            "checkpointVersion": int(getattr(task, "checkpointVersion", 0) or 0),
        },
    )
    return task, "resumed"


async def rerun_task(
    db: AsyncSession,
    *,
    scope: AccountScope,
    task_id: str,
    idempotency_key: str | None = None,
    redis_client: Redis | None = None,
) -> DurableTaskRun | None:
    """Create a NEW linked `DurableTaskRun` (`retryOfId`) leaving prior run history intact."""
    prior = (
        await db.execute(
            select(DurableTaskRun).where(
                DurableTaskRun.id == task_id,
                DurableTaskRun.tenantId == scope.tenant_id,
                DurableTaskRun.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if prior is None:
        return None
    spec = TaskSpec.model_validate(prior.objectiveJson)
    policy = WritePolicy.model_validate(prior.policyJson or {})
    fresh = await create_task_transactionally(
        db,
        scope=scope,
        spec=spec,
        policy=policy,
        conversation_id=prior.conversationId,
        parent_run_id=prior.parentRunId,
        idempotency_key=idempotency_key or f"rerun:{prior.id}:{new_id()[:8]}",
        redis_client=redis_client,
    )
    fresh.retryOfId = prior.id
    await db.flush()
    return fresh
