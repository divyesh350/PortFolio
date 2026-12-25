"""Persist and serialize swarm runs on DurableTaskRun / DurableTaskStep."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.utils import AccountScope
from app.db.models.base import utc_now
from app.db.models.workflow import DurableTaskRun, DurableTaskStep
from app.services.run_state import canonical_run_status, swarm_progress
from app.services.swarm.types import SWARM_KIND, SwarmPlan
from app.services.telemetry_bus import _publish_live_frame


def scoped_swarm(scope: AccountScope):
    return (
        DurableTaskRun.tenantId == scope.tenant_id,
        DurableTaskRun.ownerId == scope.owner_id,
        DurableTaskRun.kind == SWARM_KIND,
    )


def serialize_swarm(run: DurableTaskRun) -> dict[str, Any]:
    steps = sorted(run.steps, key=lambda item: item.stepKey)
    return {
        "id": run.id,
        "sessionId": run.sessionId,
        "title": run.title,
        "status": run.status,
        "canonicalStatus": canonical_run_status(run.status),
        "progress": swarm_progress(steps),
        "phase": run.phase,
        "errorMessage": run.errorMessage,
        "createdAt": run.createdAt.isoformat() if run.createdAt else None,
        "updatedAt": run.updatedAt.isoformat() if run.updatedAt else None,
        "prohibitions": list(run.prohibitionsJson or []),
        "steps": [
            {
                "key": step.stepKey,
                "agentId": step.kind,
                "status": step.status,
                "attempt": step.attempt,
                "dependsOn": list(step.dependsOnJson or []),
                "objective": (step.inputJson or {}).get("objective"),
                "brief": (step.inputJson or {}).get("brief"),
                "model": (step.outputJson or {}).get("model")
                or (step.checkpointJson or {}).get("model"),
                "output": (step.outputJson or {}).get("text"),
                "sources": list((step.outputJson or {}).get("sources") or []),
                "error": step.errorCode,
                "errorMessage": (step.outputJson or {}).get("errorMessage"),
                "startedAt": step.startedAt.isoformat() if step.startedAt else None,
                "completedAt": step.completedAt.isoformat() if step.completedAt else None,
            }
            for step in steps
        ],
        "finalAnswer": (run.lastCheckpointJson or {}).get("finalAnswer"),
        "assistantMessageId": (run.filtersJson or {}).get("assistantMessageId"),
        "chatRunId": (run.filtersJson or {}).get("chatRunId"),
    }


async def publish_swarm_update(redis_client: Any, run: DurableTaskRun) -> None:
    await _publish_live_frame(
        redis_client,
        {
            "kind": "swarm_update",
            "swarmId": run.id,
            "sessionId": run.sessionId,
            "status": run.status,
            "phase": run.phase,
            "tenantId": run.tenantId,
            "ownerId": run.ownerId,
            "swarm": serialize_swarm(run),
        },
        cache_in_recent=False,
    )


async def load_swarm(
    db: AsyncSession, run_id: str, *, scope: AccountScope | None = None
) -> DurableTaskRun | None:
    stmt = (
        select(DurableTaskRun)
        .options(selectinload(DurableTaskRun.steps))
        .where(DurableTaskRun.id == run_id, DurableTaskRun.kind == SWARM_KIND)
    )
    if scope is not None:
        stmt = stmt.where(*scoped_swarm(scope)[:2])
    return (await db.execute(stmt)).scalar_one_or_none()


async def create_swarm_run(
    db: AsyncSession,
    *,
    scope: AccountScope,
    session_id: str | None,
    prompt: str,
    plan: SwarmPlan,
    chat_run_id: str | None,
    user_message_id: str | None,
) -> DurableTaskRun:
    run = DurableTaskRun(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        sessionId=session_id,
        kind=SWARM_KIND,
        title=prompt[:120] or "Swarm",
        status="queued",
        phase="planned",
        prohibitionsJson=list(plan.prohibitions),
        filtersJson={
            "prompt": prompt,
            "chatRunId": chat_run_id,
            "userMessageId": user_message_id,
        },
        countersJson={"steps": len(plan.steps), "retries": 0},
        lastCheckpointJson={"plan": [_step_dict(step) for step in plan.steps]},
    )
    db.add(run)
    await db.flush()
    for step in plan.steps:
        db.add(
            DurableTaskStep(
                runId=run.id,
                stepKey=step.key,
                kind=step.agent_id,
                dependsOnJson=list(step.depends_on),
                status="pending",
                maxAttempts=2,
                isSideEffect=False,
                inputJson=_step_dict(step),
            )
        )
    await db.flush()
    return await load_swarm(db, run.id) or run


def _step_dict(step: Any) -> dict[str, Any]:
    return {
        "key": step.key,
        "agentId": step.agent_id,
        "objective": step.objective,
        "brief": step.brief,
        "outputFormat": step.output_format,
        "doneWhen": step.done_when,
        "dependsOn": list(step.depends_on),
    }


def plan_from_run(run: DurableTaskRun) -> SwarmPlan:
    from app.services.swarm.types import SwarmStepPlan

    raw_steps = (run.lastCheckpointJson or {}).get("plan") or []
    steps = []
    for row in raw_steps:
        if not isinstance(row, dict):
            continue
        steps.append(
            SwarmStepPlan(
                key=str(row.get("key") or ""),
                agent_id=str(row.get("agentId") or "research"),
                objective=str(row.get("objective") or ""),
                brief=str(row.get("brief") or ""),
                output_format=str(row.get("outputFormat") or ""),
                done_when=str(row.get("doneWhen") or ""),
                depends_on=tuple(row.get("dependsOn") or []),
            )
        )
    prompt = str((run.filtersJson or {}).get("prompt") or run.title)
    prohibitions = tuple(str(item) for item in (run.prohibitionsJson or []))
    return SwarmPlan(steps=tuple(steps), prohibitions=prohibitions, prompt=prompt)


async def mark_lease(run: DurableTaskRun, owner: str) -> None:
    run.leaseOwner = owner
    run.leaseExpiresAt = utc_now() + timedelta(minutes=5)
    run.fenceToken = int(run.fenceToken or 0) + 1
    run.status = "running"
    run.updatedAt = utc_now()
