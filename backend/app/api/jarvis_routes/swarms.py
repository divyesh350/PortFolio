"""Scoped swarm read, cancel, and step-retry endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from sqlalchemy import desc, select
from sqlalchemy.orm import selectinload

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import enqueue_arq_job, get_redis, resolve_account_scope
from app.db.models.workflow import DurableTaskRun
from app.services.swarm.runner import swarm_cancel_key
from app.services.swarm.store import load_swarm, publish_swarm_update, scoped_swarm, serialize_swarm

router = APIRouter()


@router.get("/swarms")
async def list_swarms(
    _: SignedInAdmin,
    db: DatabaseSession,
    sessionId: str | None = Query(default=None),
    activeOnly: bool = Query(default=False),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    stmt = (
        select(DurableTaskRun)
        .options(selectinload(DurableTaskRun.steps))
        .where(*scoped_swarm(scope))
        .order_by(desc(DurableTaskRun.createdAt))
        .limit(20)
    )
    if sessionId:
        stmt = stmt.where(DurableTaskRun.sessionId == sessionId)
    if activeOnly:
        stmt = stmt.where(DurableTaskRun.status.in_(("queued", "running", "paused")))
    rows = (await db.execute(stmt)).scalars().all()
    return [serialize_swarm(row) for row in rows]


@router.get("/swarms/{swarm_id}")
async def get_swarm(
    swarm_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    run = await load_swarm(db, swarm_id, scope=resolve_account_scope())
    if run is None:
        raise HTTPException(404, "Swarm not found")
    return serialize_swarm(run)


@router.post("/swarms/{swarm_id}/cancel")
async def cancel_swarm(
    swarm_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    run = await load_swarm(db, swarm_id, scope=scope)
    if run is None:
        raise HTTPException(404, "Swarm not found")
    redis_client = get_redis(request)
    if redis_client is not None:
        await redis_client.set(swarm_cancel_key(run.id), "1", ex=600)
    if run.status in {"queued", "running", "paused"}:
        run.status = "cancelled"
        run.phase = "cancelled"
        for step in run.steps:
            if step.status in {"pending", "queued", "running"}:
                step.status = "cancelled"
        await db.commit()
        run = await load_swarm(db, swarm_id, scope=scope) or run
        await publish_swarm_update(redis_client, run)
        chat_run_id = str((run.filtersJson or {}).get("chatRunId") or "")
        if chat_run_id:
            from app.services.telemetry_bus import attach_run

            handle = await attach_run(db, redis_client, chat_run_id)
            if handle is not None and handle.run.status == "running":
                await handle.finish("cancelled", "Swarm cancelled")
    return {"ok": True, "swarm": serialize_swarm(run)}


@router.post("/swarms/{swarm_id}/steps/{step_key}/retry")
async def retry_swarm_step(
    swarm_id: str,
    step_key: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    run = await load_swarm(db, swarm_id, scope=scope)
    if run is None:
        raise HTTPException(404, "Swarm not found")
    step = next((item for item in run.steps if item.stepKey == step_key), None)
    if step is None:
        raise HTTPException(404, "Swarm step not found")
    if step.status not in {"failed", "cancelled"}:
        raise HTTPException(409, "Only failed or cancelled steps can be retried")
    step.status = "pending"
    step.attempt = 0
    step.errorCode = None
    step.outputJson = None
    step.completedAt = None
    run.status = "queued"
    run.phase = "retry"
    run.leaseExpiresAt = None
    await db.commit()
    queued = await enqueue_arq_job("run_swarm", run.id)
    if not queued:
        raise HTTPException(503, "Could not queue swarm retry")
    run = await load_swarm(db, swarm_id, scope=scope) or run
    await publish_swarm_update(get_redis(request), run)
    return {"ok": True, "swarm": serialize_swarm(run)}
