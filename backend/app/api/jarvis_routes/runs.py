"""Jarvis runs."""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.jarvis_routes.shared import _get_redis
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import redis_get_str, redis_set_str
from app.db.models.jarvis import (
    JarvisExecutionRun,
    JarvisSettings,
    JarvisToolCallEvent,
)
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_session
from app.services.agent_registry import serialize_agents
from app.services.llm_router import list_available_models
from app.services.orchestrator import (
    run_neural_turn,
)
from app.services.telemetry_bus import (
    LIVE_EVENTS_CHANNEL,
    load_recent_snapshot,
    request_run_cancel,
    serialize_event,
    serialize_run,
)
from app.services.tool_registry import build_connected_tools_snapshot

router = APIRouter()


class TurnRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=4000)
    saveMessages: bool = True
    agentId: str = "auto"
    providerOverride: str | None = None
    modelOverride: str | None = None
    browserProvider: str | None = None
    sessionId: str | None = None
    turnId: str | None = None


@router.get("/tools")
async def get_connected_tools(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return live status and 24h run telemetry for every connected JARVIS tool."""
    return await build_connected_tools_snapshot(db)


@router.get("/runs")
async def list_execution_runs(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=20, ge=1, le=100),
) -> list[dict[str, Any]]:
    """List recent Neural Core execution runs with nested events."""
    runs = (
        (
            await db.execute(
                select(JarvisExecutionRun).order_by(desc(JarvisExecutionRun.startedAt)).limit(limit)
            )
        )
        .scalars()
        .all()
    )
    out: list[dict[str, Any]] = []
    for run in runs:
        await db.refresh(run, ["events"])
        out.append(
            {
                **serialize_run(run),
                "events": [
                    serialize_event(ev) for ev in sorted(run.events, key=lambda e: e.sequence)
                ],
            }
        )
    return out


@router.get("/runs/{run_id}/events")
async def replay_run_events(
    run_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    after_sequence: int = Query(default=0, alias="afterSequence", ge=0),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    """Recover committed events for a single execution from its last seen sequence."""
    run = await db.get(JarvisExecutionRun, run_id)
    if run is None:
        raise HTTPException(404, "Execution run not found")
    events = (
        await db.scalars(
            select(JarvisToolCallEvent)
            .where(
                JarvisToolCallEvent.runId == run_id,
                JarvisToolCallEvent.sequence > after_sequence,
            )
            .order_by(JarvisToolCallEvent.sequence)
            .limit(limit + 1)
        )
    ).all()
    page = events[:limit]
    return {
        "run": serialize_run(run),
        "events": [serialize_event(event) for event in page],
        "nextSequence": page[-1].sequence if page else after_sequence,
        "hasMore": len(events) > limit,
    }


@router.post("/runs/cancel-active")
async def cancel_active_runs(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Cancel all currently running JARVIS execution runs."""
    cancelled = await request_run_cancel(db, _get_redis(request), run_id=None)
    return {"ok": True, "cancelledCount": len(cancelled), "runs": cancelled}


@router.post("/runs/{run_id}/cancel")
async def cancel_run_by_id(
    run_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Cancel a specific active JARVIS execution run by ID."""
    cancelled = await request_run_cancel(db, _get_redis(request), run_id=run_id)
    return {"ok": True, "runId": run_id, "cancelled": len(cancelled) > 0, "runs": cancelled}


@router.get("/events/stream")
async def stream_telemetry_events(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    """Stream live Neural Core tool & execution events via SSE."""
    redis_client = _get_redis(request)

    async def snapshot_frame() -> str:
        snapshot = await load_recent_snapshot(db, limit_events=40)
        await db.rollback()
        return f"event: snapshot\ndata: {json.dumps(snapshot, default=str)}\n\n"

    async def event_generator() -> AsyncIterator[str]:
        if redis_client is None:
            yield await snapshot_frame()
            return

        pubsub = redis_client.pubsub()
        try:
            # Subscribe first so events committed during the snapshot are also queued.
            await pubsub.subscribe(LIVE_EVENTS_CHANNEL)
            yield await snapshot_frame()
            while True:
                if await request.is_disconnected():
                    break
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if msg and isinstance(msg.get("data"), str):
                    raw_data = msg["data"]
                    if '"kind": "token"' in raw_data or '"kind":"token"' in raw_data:
                        evt_name = "token"
                    elif (
                        '"kind": "skill_suggestion"' in raw_data
                        or '"kind":"skill_suggestion"' in raw_data
                    ):
                        evt_name = "skill_suggestion"
                    else:
                        evt_name = "telemetry"
                    yield f"event: {evt_name}\ndata: {raw_data}\n\n"
                else:
                    yield ": ping\n\n"
                    await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
        finally:
            with contextlib.suppress(Exception):
                await pubsub.unsubscribe(LIVE_EVENTS_CHANNEL)
                await pubsub.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/background")
async def background_tasks(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    from app.services.background_agents import recent_tasks

    return await recent_tasks(db)


@router.post("/background/{task_id}/cancel")
async def stop_background_task(
    task_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    from app.services.background_agents import ACTIVE, TAG

    row = await db.get(JarvisArtifact, task_id, with_for_update=True)
    if not row or TAG not in (row.tagsJson or []) or row.summary not in ACTIVE:
        raise HTTPException(409, "Task no longer active")
    row.summary = "Cancelled"
    await db.commit()
    return {"ok": True}


@router.post("/turn")
async def execute_neural_turn(
    payload: TurnRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Run one Neural Core turn through routing, tools, and live telemetry with optional idempotency."""
    redis_client = _get_redis(request)
    hdrs = getattr(request, "headers", None)
    idemp_key = (
        payload.turnId
        or (hdrs.get("x-idempotency-key") if hdrs else None)
        or (hdrs.get("idempotency-key") if hdrs else None)
    )
    if idemp_key:
        cache_key = f"jarvis:turn:idemp:{idemp_key}"
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            with contextlib.suppress(json.JSONDecodeError, TypeError):
                parsed = json.loads(cached)
                if isinstance(parsed, dict):
                    return {**parsed, "deduplicated": True}

    result = await run_neural_turn(
        db,
        redis_client,
        prompt=payload.prompt,
        save_messages=payload.saveMessages,
        agent_id=payload.agentId,
        provider_override=payload.providerOverride,
        model_override=payload.modelOverride,
        browser_provider=payload.browserProvider,
        session_id=payload.sessionId,
        disconnect_check=request.is_disconnected,
    )
    if idemp_key and isinstance(result, dict) and not result.get("cancelled"):
        await redis_set_str(
            redis_client,
            f"jarvis:turn:idemp:{idemp_key}",
            json.dumps(result, default=str),
            ex=600,
        )
    return result


@router.get("/agents-and-models")
async def get_agents_and_models(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return specialist agent roster and dynamically unlocked LLM providers/models."""
    models_data = await list_available_models(db)
    settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
    return {
        "agents": serialize_agents(),
        "rotationPolicy": settings_row.llmRotationPolicy if settings_row else "free_first_best",
        "agentModelOverrides": (settings_row.agentModelOverrides or {}) if settings_row else {},
        **models_data,
    }
