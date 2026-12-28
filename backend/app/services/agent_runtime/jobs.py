"""Scoped dispatch, lease recovery and result persistence for durable specialist tasks."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

from arq import create_pool
from arq.connections import RedisSettings
from sqlalchemy import func, select

from app.core.config import get_settings
from app.core.utils import AccountScope, account_context
from app.db.models.workflow import DurableTaskRun as Task
from app.db.models.workflow import JarvisOutboxEvent as Event
from app.db.session import apply_rls_scope
from app.services.agent_runtime.contracts import RunState, RuntimeEventType
from app.services.agent_runtime.specialist import research
from app.services.agent_runtime.task_service import (
    claim_task,
    emit_journal_event,
    heartbeat_task,
    is_task_cancelled,
    release_lease_on_shutdown,
)
from app.services.llm_router import call_llm
from app.services.research_tools import web_search

logger = logging.getLogger(__name__)
MAX_OUTBOX_ATTEMPTS = 10
TASK_HANDLERS = {"specialist.research": research}


async def bind(db, scope):
    await apply_rls_scope(db, tenant_id=scope.tenant_id, owner_id=scope.owner_id)


async def record(db, scope, task, event, redis_client=None):
    await emit_journal_event(
        db,
        redis_client,
        scope=scope,
        event_type=event,
        run_id=task.parentRunId or task.id,
        task_id=task.id,
        conversation_id=task.conversationId,
        data={
            "state": "succeeded" if task.status == "completed" else task.status,
            "phase": task.phase,
            "title": task.title,
        },
        publish=redis_client is not None,
    )


async def dispatch(maker, scopes, url, *, pool=None):
    owned_pool = pool is None
    arq_pool = pool or await create_pool(RedisSettings.from_dsn(url))
    try:
        for tenant, owner in scopes:
            scope = AccountScope(tenant_id=tenant, owner_id=owner)
            with account_context(tenant, owner):
                try:
                    async with maker() as db:
                        await bind(db, scope)
                        await deliver(db, arq_pool, scope)
                        await db.commit()
                except Exception:
                    logger.exception("Specialist queue reconciliation failed")
    finally:
        if owned_pool:
            await arq_pool.aclose()


async def deliver(db, pool, scope):
    now = datetime.now(UTC)
    stmt = (
        select(Task, Event)
        .join(Event, Event.aggregateId == Task.id)
        .where(
            Event.tenantId == scope.tenant_id,
            Event.ownerId == scope.owner_id,
            Event.jobName == "run_specialist_graph_job",
            Event.availableAt <= now,
            Task.tenantId == scope.tenant_id,
            Task.ownerId == scope.owner_id,
            Task.kind.like("specialist.%"),
            Task.cancelRequestedAt.is_(None),
            (Task.status == "queued")
            | ((Task.status == "running") & (Task.leaseExpiresAt < func.now())),
        )
        .order_by(Event.availableAt)
        .limit(30)
        .with_for_update(skip_locked=True)
    )
    for task, event in (await db.execute(stmt)).all():
        if task.attempt >= task.maxAttempts or event.attempts >= MAX_OUTBOX_ATTEMPTS:
            task.status = "failed"
            task.phase = "stale"
            task.finishedAt = now
            task.errorCode = (
                "STALE_LEASE" if task.attempt >= task.maxAttempts else "OUTBOX_EXHAUSTED"
            )
            task.errorSummary = (
                "The worker stopped and reached the retry limit."
                if task.attempt >= task.maxAttempts
                else "Queue delivery reached the retry limit."
            )
            task.leaseOwner = task.leaseExpiresAt = None
            event.status = "dead_letter"
            await record(db, scope, task, RuntimeEventType.TASK_FAILED)
            continue
        # A lost Redis job can be sent again. Claim and completion are fenced by Postgres.
        job = await pool.enqueue_job(
            "run_specialist_graph_job",
            task.id,
            scope.tenant_id,
            scope.owner_id,
            _job_id=f"specialist:{task.id}:{task.fenceToken}:{int(now.timestamp()) // 120}",
        )
        event.availableAt = now + timedelta(seconds=120)
        event.attempts += 1
        if job is not None:
            task.enqueueConfirmedAt = event.processedAt = now
            event.status = "processed"


async def execute(maker, redis, scope, task_id):
    cfg = get_settings()
    token = uuid4().hex
    heartbeat_s = max(5, min(30, cfg.jarvis_task_heartbeat_seconds))
    timeout_s = max(30, cfg.jarvis_agent_max_background_seconds)
    async with maker() as db:
        await bind(db, scope)
        task = await claim_task(db, task_id=task_id, lease_owner=token, scope=scope)
        if task is None:
            return "skipped"
        claimed_fence = int(task.fenceToken or 1)
        task_snapshot = SimpleNamespace(
            id=task.id,
            tenantId=task.tenantId,
            ownerId=task.ownerId,
            conversationId=task.conversationId,
            parentRunId=task.parentRunId,
            kind=task.kind,
            title=task.title,
            objectiveJson=dict(task.objectiveJson or {}),
            policyJson=dict(task.policyJson or {}),
            attempt=int(task.attempt or 1),
            maxAttempts=int(task.maxAttempts or cfg.jarvis_agent_max_attempts),
        )
        await record(db, scope, task, RuntimeEventType.TASK_UPDATED, redis_client=redis)
        await db.commit()

    # Release the claim DB session before external search/LLM calls so pools stay free.
    async def _check_cancel() -> None:
        if await is_task_cancelled(redis, scope, task_id):
            raise asyncio.CancelledError("Task cancelled")

    async def _short_search(unused_db, query, **kwargs):
        del unused_db
        async with maker() as sdb:
            await bind(sdb, scope)
            return await web_search(sdb, query, **kwargs)

    async def _short_llm(unused_db, rds, **kwargs):
        del unused_db
        async with maker() as ldb:
            await bind(ldb, scope)
            res = await call_llm(ldb, rds, **kwargs)
            await ldb.commit()
            return res

    handler = TASK_HANDLERS.get(task_snapshot.kind, research)
    work = asyncio.create_task(
        handler(task_snapshot, None, redis, _short_search, _short_llm, check_cancel=_check_cancel)
    )
    reply = None
    error = None
    retryable_failure = False
    try:
        async with asyncio.timeout(timeout_s):
            while not (await asyncio.wait({work}, timeout=heartbeat_s))[0]:
                if await is_task_cancelled(redis, scope, task_id):
                    work.cancel()
                    return "superseded"
                async with maker() as pulse:
                    await bind(pulse, scope)
                    if not await heartbeat_task(
                        pulse,
                        task_id=task_id,
                        lease_owner=token,
                        fence_token=claimed_fence,
                        scope=scope,
                    ):
                        return "superseded"
                    await pulse.commit()
            result = work.result()
            if (
                result.state == RunState.SUCCEEDED
                and result.evidence_ids
                and result.reply.strip()
                and not result.warnings
            ):
                reply = result.reply
            else:
                error = result.error_code or "UNVERIFIED_RESULT"
                retryable_failure = error in {"MODEL_UNAVAILABLE"}
    except asyncio.CancelledError:
        work.cancel()
        await asyncio.gather(work, return_exceptions=True)
        # Graceful SIGTERM releases lease immediately instead of waiting for TTL expiry.
        async with maker() as rel:
            await bind(rel, scope)
            await release_lease_on_shutdown(
                rel,
                task_id=task_id,
                lease_owner=token,
                fence_token=claimed_fence,
                scope=scope,
            )
            await rel.commit()
        raise
    except TimeoutError:
        error = "TASK_TIMEOUT"
        retryable_failure = True
    except Exception as exc:
        logger.warning("Specialist stopped: %s", type(exc).__name__)
        error = "RESEARCH_FAILED"
        retryable_failure = exc.__class__.__name__ in {"ConnectError", "ReadTimeout", "HTTPError"}
    finally:
        work.cancel()
        await asyncio.gather(work, return_exceptions=True)

    async with maker() as db:
        await bind(db, scope)
        row = await db.scalar(
            select(Task)
            .where(
                Task.id == task_id,
                Task.tenantId == scope.tenant_id,
                Task.ownerId == scope.owner_id,
                Task.status == "running",
                Task.leaseOwner == token,
                Task.fenceToken == claimed_fence,
                Task.cancelRequestedAt.is_(None),
                Task.leaseExpiresAt > func.now(),
            )
            .with_for_update()
        )
        if row is None:
            return "superseded"
        now = datetime.now(UTC)
        row.leaseOwner = row.leaseExpiresAt = None
        row.updatedAt = now
        if reply:
            row.status = row.phase = "completed"
            row.finishedAt = now
            row.errorCode = None
            row.errorSummary = None
            row.lastCheckpointJson = {"reply": reply}
            evt = RuntimeEventType.TASK_COMPLETED
        elif retryable_failure and int(row.attempt or 0) < int(row.maxAttempts or 3):
            row.status = "queued"
            row.phase = "retry_scheduled"
            row.errorCode = error
            row.errorSummary = "Transient failure; retry scheduled."
            evt = RuntimeEventType.TASK_UPDATED
        else:
            row.status = row.phase = "failed"
            row.finishedAt = now
            row.errorCode = error
            row.errorSummary = (
                "Research could not be verified. Check search and model availability."
            )
            row.lastCheckpointJson = None
            evt = RuntimeEventType.TASK_FAILED
        await record(db, scope, row, evt, redis_client=redis)
        await db.commit()
        return row.status


async def queue_research(db, scope, tasks, session_id, turn_id, prompt):
    from app.services.agent_runtime.contracts import TaskSpec, WritePolicy
    from app.services.agent_runtime.policy import resolve_effective_policy, side_effect_allowed
    from app.services.agent_runtime.task_service import create_task_transactionally
    from app.services.background_agents import DispatchResult

    policy = resolve_effective_policy(server_default=WritePolicy(), user_text=prompt)
    if not side_effect_allowed(policy, "background") or not policy.allow_artifact_write:
        return DispatchResult("No research task was saved because of your privacy settings.", ())
    if len(tasks) > 4 or any(not q.strip() or len(q) > 240 for _, q in tasks):
        return DispatchResult(
            "Please use up to four short public research queries (240 characters each).", ()
        )
    await bind(db, scope)
    accepted = []
    for index, (kind, query) in enumerate(tasks):
        spec = TaskSpec(
            title=query[:200],
            objective=query,
            agent_role="research",
            deliverable="A short summary with numbered sources.",
        )
        task = await create_task_transactionally(
            db,
            scope=scope,
            spec=spec,
            policy=policy,
            conversation_id=session_id,
            idempotency_key=f"research:{turn_id}:{index}",
        )
        accepted.append((kind, task.id))
    await db.commit()
    await bind(db, scope)
    return DispatchResult(
        "Research queued. Open Tasks to follow progress, cancel, or read the sources.",
        tuple(accepted),
    )


async def conversation_research(db, scope, session_id, *, active_only=False):
    if not session_id:
        return []
    await bind(db, scope)
    stmt = select(Task).where(
        Task.tenantId == scope.tenant_id,
        Task.ownerId == scope.owner_id,
        Task.conversationId == session_id,
        Task.kind.like("specialist.%"),
    )
    if active_only:
        stmt = stmt.where(Task.status.in_(("queued", "running")))
    return list(await db.scalars(stmt.order_by(Task.createdAt.desc()).limit(5)))


async def stop_research(db, scope, session_id, redis):
    from app.services.agent_runtime.task_service import cancel_task

    rows = await conversation_research(db, scope, session_id, active_only=True)
    if len(rows) != 1:
        return [], len(rows) > 1
    task = await cancel_task(db, redis, scope=scope, task_id=rows[0].id)
    return ([task.id] if task and task.status == "cancelled" else []), False


async def research_status(db, scope, session_id):
    rows = await conversation_research(db, scope, session_id)
    if not rows:
        return ""
    lines = []
    for task in rows:
        lines.append(f"{task.title} — {task.status}")
        if task.status == "completed" and isinstance(task.lastCheckpointJson, dict):
            lines.append(str(task.lastCheckpointJson.get("reply") or "")[:800])
    return "\n".join(lines) + "\nOpen Tasks for full results and sources."
