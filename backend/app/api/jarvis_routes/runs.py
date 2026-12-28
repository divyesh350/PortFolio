"""JARVIS runs."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.auth import check_distributed_rate_limit
from app.core.utils import (
    IMPORT_CHUNK_CHARS,
    MAX_IMPORT_BYTES,
    MAX_IMPORT_CHUNKS,
    MAX_TURN_CHARS,
    MAX_TURN_UTF8_BYTES,
    get_redis,
    owned,
    redis_delete,
    redis_get_str,
    redis_set_str,
    resolve_account_scope,
    scope_redis_key,
)
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisExecutionRun,
    JarvisMessage,
    JarvisSettings,
    JarvisToolCallEvent,
)
from app.rag.memory_service import persist_turn_facts, split_into_sections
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

logger = logging.getLogger(__name__)
router = APIRouter()


class TurnRequest(BaseModel):
    # Accept oversized prompts into the handler so we return an actionable import suggestion
    # with consistent Unicode codepoint length semantics rather than a generic 422 payload.
    prompt: str = Field(..., min_length=1, max_length=200_000)
    saveMessages: bool = True
    agentId: str = "auto"
    providerOverride: str | None = None
    modelOverride: str | None = None
    browserProvider: str | None = None
    sessionId: str | None = None
    turnId: str | None = None


class PrivateImportRequest(BaseModel):
    title: str = Field(default="Private Import", min_length=1, max_length=140)
    content: str = Field(..., min_length=1)
    sessionId: str | None = None
    previewOnly: bool = False
    chunkChars: int = Field(default=IMPORT_CHUNK_CHARS, ge=500, le=MAX_TURN_CHARS)
    selectedHashes: list[str] | None = None


@router.get("/tools")
async def get_connected_tools(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return live status and 24h run telemetry for every connected JARVIS tool."""
    return await build_connected_tools_snapshot(db)


@router.get("/runs")
async def list_execution_runs(
    admin: SignedInAdmin,
    db: DatabaseSession,
    limit: int = Query(default=20, ge=1, le=100),
) -> list[dict[str, Any]]:
    """List recent scoped Neural Core execution runs with nested events."""
    scope = resolve_account_scope(admin)
    runs = (
        (
            await db.execute(
                select(JarvisExecutionRun)
                .where(
                    JarvisExecutionRun.tenantId == scope.tenant_id,
                    JarvisExecutionRun.ownerId == scope.owner_id,
                )
                .order_by(desc(JarvisExecutionRun.startedAt))
                .limit(limit)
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
    admin: SignedInAdmin,
    db: DatabaseSession,
    after_sequence: int = Query(default=0, alias="afterSequence", ge=0),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    """Recover committed events for a single scoped execution from its last seen sequence."""
    scope = resolve_account_scope(admin)
    run = await db.get(JarvisExecutionRun, run_id)
    if (
        run is None
        or getattr(run, "tenantId", "default") != scope.tenant_id
        or getattr(run, "ownerId", "default") != scope.owner_id
    ):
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Cancel all currently running JARVIS execution runs for this account."""
    scope = resolve_account_scope(admin)
    cancelled = await request_run_cancel(db, get_redis(request), run_id=None, scope=scope)
    return {"ok": True, "cancelledCount": len(cancelled), "runs": cancelled}


@router.post("/runs/{run_id}/cancel")
async def cancel_run_by_id(
    run_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Cancel a specific active JARVIS execution run belonging to this account."""
    scope = resolve_account_scope(admin)
    cancelled = await request_run_cancel(db, get_redis(request), run_id=run_id, scope=scope)
    return {"ok": True, "runId": run_id, "cancelled": len(cancelled) > 0, "runs": cancelled}


@router.get("/events/stream")
async def stream_telemetry_events(
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> StreamingResponse:
    """Stream live scoped Neural Core tool & execution events via SSE."""
    redis_client = get_redis(request)
    scope = resolve_account_scope(admin)

    async def snapshot_frame() -> str:
        snapshot = await load_recent_snapshot(db, limit_events=40, scope=scope)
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
                    try:
                        parsed = json.loads(raw_data)
                    except json.JSONDecodeError:
                        continue
                    frame_tid = str(parsed.get("tenantId") or "")
                    frame_oid = str(parsed.get("ownerId") or "")
                    # Strict tenant & owner stream isolation — drop unscoped frames.
                    if not frame_tid or not frame_oid:
                        continue
                    if frame_tid != scope.tenant_id or frame_oid != scope.owner_id:
                        continue
                    evt_seq = parsed.get("seq")
                    id_prefix = f"id: {evt_seq}\n" if evt_seq else ""
                    kind = parsed.get("kind")
                    if kind == "token":
                        evt_name = "token"
                    elif kind == "skill_suggestion":
                        evt_name = "skill_suggestion"
                    elif kind == "background_update":
                        evt_name = "background_update"
                    elif kind == "swarm_update":
                        evt_name = "swarm_update"
                    elif kind == "task_update":
                        evt_name = str(parsed.get("type") or "task.updated")
                    else:
                        evt_name = "telemetry"
                    yield f"{id_prefix}event: {evt_name}\ndata: {raw_data}\n\n"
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
    admin: SignedInAdmin,
    db: DatabaseSession,
    session_id: str | None = Query(default=None, alias="sessionId"),
) -> list[dict[str, Any]]:
    from app.services.background_agents import recent_tasks

    return await recent_tasks(db, scope=resolve_account_scope(admin), session_id=session_id)


@router.post("/background/{task_id}/cancel")
async def stop_background_task(
    task_id: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    from app.services.background_agents import cancel_background_task

    result = await cancel_background_task(db, task_id, scope=resolve_account_scope(admin))
    if not result["ok"]:
        raise HTTPException(404, "Task not found")
    if not result["cancelledIds"]:
        raise HTTPException(409, "Task no longer active")
    return result


@router.post("/background/{task_id}/retry")
async def retry_task(task_id: str, admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    from app.services.background_agents import retry_background_task

    result = await retry_background_task(db, task_id, scope=resolve_account_scope(admin))
    if result["ok"]:
        return result
    if result["state"] == "not_found":
        raise HTTPException(404, "Task not found")
    if result["state"] == "Queue unavailable":
        raise HTTPException(503, "Queue unavailable")
    raise HTTPException(409, "Task cannot be retried in its current state")


@router.post("/imports")
async def import_private_sections(
    payload: PrivateImportRequest,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> Any:
    """Preview or run an explicit private, deduplicated, chunked text import (never auto-published)."""
    scope = resolve_account_scope(admin)
    raw_bytes = len(payload.content.encode("utf-8"))
    if raw_bytes > MAX_IMPORT_BYTES:
        return JSONResponse(
            status_code=413,
            content={
                "success": False,
                "error": {
                    "code": "IMPORT_TOO_LARGE",
                    "message": f"Import exceeds the {MAX_IMPORT_BYTES:,}-byte limit.",
                    "maxBytes": MAX_IMPORT_BYTES,
                    "actualBytes": raw_bytes,
                },
            },
        )
    allowed, _ = await check_distributed_rate_limit(
        request, f"import:{scope.tenant_id}:{scope.owner_id}", limit=12, window_ms=60_000
    )
    if not allowed:
        raise HTTPException(429, "Too many import requests. Please wait a moment and retry.")

    sections = split_into_sections(
        payload.content,
        max_chunk_chars=payload.chunkChars,
        max_chunks=MAX_IMPORT_CHUNKS,
    )
    if payload.previewOnly:
        return {
            "preview": True,
            "totalChars": len(payload.content),
            "totalBytes": raw_bytes,
            "chunkCount": len(sections),
            "duplicateCount": sum(1 for s in sections if s["duplicate"]),
            "overLimitCount": sum(1 for s in sections if s["overLimit"]),
            "sections": [
                {
                    "index": s["index"],
                    "heading": s["heading"],
                    "charCount": s["charCount"],
                    "hash": s["hash"],
                    "duplicate": s["duplicate"],
                    "overLimit": s["overLimit"],
                    "preview": s["content"][:280],
                }
                for s in sections
            ],
        }

    session_id = payload.sessionId
    is_temporary = False
    memory_enabled = True
    if session_id:
        sess = await db.get(JarvisChatSession, session_id)
        if (
            sess is None
            or getattr(sess, "tenantId", "default") != scope.tenant_id
            or getattr(sess, "ownerId", "default") != scope.owner_id
        ):
            raise HTTPException(404, "Chat session not found")
        is_temporary = bool(getattr(sess, "isTemporary", False))
        memory_enabled = bool(getattr(sess, "memoryEnabled", True))

    selected_set = set(payload.selectedHashes) if payload.selectedHashes else None
    results: list[dict[str, Any]] = []
    saved_total = 0
    review_total = 0
    skipped_total = 0
    failed_total = 0
    for sec in sections:
        if sec["overLimit"] or sec["duplicate"]:
            skipped_total += 1
            results.append(
                {
                    "index": sec["index"],
                    "heading": sec["heading"],
                    "hash": sec["hash"],
                    "status": "skipped",
                    "reason": "over_chunk_limit" if sec["overLimit"] else "duplicate",
                }
            )
            continue
        if selected_set is not None and sec["hash"] not in selected_set:
            skipped_total += 1
            results.append(
                {
                    "index": sec["index"],
                    "heading": sec["heading"],
                    "hash": sec["hash"],
                    "status": "skipped",
                    "reason": "deselected",
                }
            )
            continue
        try:
            msg_id: str | None = None
            if session_id and not is_temporary and memory_enabled:
                msg = JarvisMessage(
                    sessionId=session_id,
                    role="user",
                    content=sec["content"],
                    metadataJson={
                        "privateImport": True,
                        "importTitle": payload.title,
                        "chunkIndex": sec["index"],
                        "chunkHash": sec["hash"],
                    },
                )
                db.add(msg)
                await db.flush()
                msg_id = msg.id
                await db.commit()
                from app.db.session import apply_rls_scope

                await apply_rls_scope(db, tenant_id=scope.tenant_id, owner_id=scope.owner_id)
            receipt = await persist_turn_facts(
                db,
                scope=scope,
                session_id=session_id,
                message_id=msg_id,
                user_prompt=sec["content"],
                is_temporary=is_temporary,
                memory_enabled=memory_enabled,
                source_type="private_import",
                try_embedding=False,
            )
            saved_total += int(receipt.get("savedCount") or 0)
            review_total += int(receipt.get("needsReviewCount") or 0)
            skipped_total += int(receipt.get("skippedCount") or 0)
            failed_total += int(receipt.get("failedCount") or 0)
            results.append(
                {
                    "index": sec["index"],
                    "heading": sec["heading"],
                    "hash": sec["hash"],
                    "messageId": msg_id,
                    "status": receipt.get("status", "skipped"),
                    "savedCount": receipt.get("savedCount", 0),
                    "needsReviewCount": receipt.get("needsReviewCount", 0),
                    "skippedCount": receipt.get("skippedCount", 0),
                    "failedCount": receipt.get("failedCount", 0),
                }
            )
        except Exception:
            await db.rollback()
            failed_total += 1
            results.append(
                {
                    "index": sec["index"],
                    "heading": sec["heading"],
                    "hash": sec["hash"],
                    "status": "failed",
                    "reason": "import_chunk_error",
                }
            )

    return {
        "preview": False,
        "title": payload.title,
        "sessionId": session_id,
        "savedCount": saved_total,
        "needsReviewCount": review_total,
        "skippedCount": skipped_total,
        "failedCount": failed_total,
        "chunks": results,
    }


@router.post("/turn")
async def execute_neural_turn(
    payload: TurnRequest,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> Any:
    """Run one Neural Core turn with length/byte bounds, scoped idempotency, and live telemetry."""
    scope = resolve_account_scope(admin)
    redis_client = get_redis(request)

    char_count = len(payload.prompt)
    byte_count = len(payload.prompt.encode("utf-8"))
    if char_count > MAX_TURN_CHARS or byte_count > MAX_TURN_UTF8_BYTES:
        return JSONResponse(
            status_code=413,
            content={
                "success": False,
                "error": {
                    "code": "PROMPT_TOO_LONG",
                    "message": (
                        f"Message is {char_count:,} characters ({byte_count:,} bytes), "
                        f"over the single-message limit of {MAX_TURN_CHARS:,} characters. "
                        "Use Private Import to split it into sections without losing text."
                    ),
                    "maxChars": MAX_TURN_CHARS,
                    "actualChars": char_count,
                    "maxBytes": MAX_TURN_UTF8_BYTES,
                    "actualBytes": byte_count,
                    "canImport": True,
                },
            },
        )

    allowed, _ = await check_distributed_rate_limit(
        request, f"turn:{scope.tenant_id}:{scope.owner_id}", limit=40, window_ms=60_000
    )
    if not allowed:
        return JSONResponse(
            status_code=429,
            content={
                "success": False,
                "error": {
                    "code": "RATE_LIMITED",
                    "message": "Too many messages sent quickly. Wait a few seconds and retry.",
                },
            },
        )

    if payload.sessionId:
        sess = await db.get(JarvisChatSession, payload.sessionId)
        if (
            sess is None
            or getattr(sess, "tenantId", "default") != scope.tenant_id
            or getattr(sess, "ownerId", "default") != scope.owner_id
        ):
            raise HTTPException(404, "Chat session not found")

    hdrs = getattr(request, "headers", None)
    idemp_key = (
        payload.turnId
        or (hdrs.get("x-client-turn-id") if hdrs else None)
        or (hdrs.get("x-idempotency-key") if hdrs else None)
        or (hdrs.get("idempotency-key") if hdrs else None)
    )
    cache_key = (
        scope_redis_key(scope, f"jarvis:turn:idemp:{payload.sessionId or 'none'}:{idemp_key}")
        if idemp_key
        else None
    )
    inflight_key = (
        scope_redis_key(scope, f"jarvis:turn:inflight:{payload.sessionId or 'none'}:{idemp_key}")
        if idemp_key
        else None
    )

    if idemp_key and cache_key:
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            with contextlib.suppress(json.JSONDecodeError, TypeError):
                parsed = json.loads(cached)
                if isinstance(parsed, dict):
                    return {**parsed, "deduplicated": True}

        # Reconcile persisted turns in Postgres if Redis cache expired or restarted.
        if payload.saveMessages and payload.sessionId:
            existing_user = (
                await db.execute(
                    select(JarvisMessage)
                    .where(
                        JarvisMessage.sessionId == payload.sessionId,
                        JarvisMessage.clientTurnId == idemp_key,
                        JarvisMessage.role == "user",
                    )
                    .order_by(desc(JarvisMessage.createdAt))
                    .limit(1)
                )
            ).scalar_one_or_none()
            if existing_user is not None:
                existing_reply = (
                    await db.execute(
                        select(JarvisMessage)
                        .where(
                            JarvisMessage.sessionId == payload.sessionId,
                            JarvisMessage.role == "assistant",
                            JarvisMessage.metadataJson["inReplyTo"].astext == existing_user.id,
                        )
                        .order_by(JarvisMessage.createdAt.asc())
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if existing_reply is not None:
                    meta = (
                        existing_reply.metadataJson
                        if isinstance(existing_reply.metadataJson, dict)
                        else {}
                    )
                    return {
                        "sessionId": payload.sessionId,
                        "messageId": existing_reply.id,
                        "userMessageId": existing_user.id,
                        "reply": existing_reply.content,
                        "runId": meta.get("runId"),
                        "model": meta.get("model"),
                        "agents": meta.get("agents") or [],
                        "regions": meta.get("regions") or [],
                        "memoryReceipt": existing_reply.memoryReceiptJson
                        or meta.get("memoryReceipt"),
                        "deduplicated": True,
                    }

        # Guard concurrent duplicate submissions with an atomic Redis SET NX lock.
        if redis_client is not None and inflight_key:
            try:
                acquired = await redis_client.set(inflight_key, "1", ex=180, nx=True)
                if not acquired:
                    return JSONResponse(
                        status_code=409,
                        content={
                            "success": False,
                            "error": {
                                "code": "TURN_IN_PROGRESS",
                                "message": "This message is already being processed. Wait a moment before retrying.",
                            },
                        },
                    )
            except Exception as exc:
                logger.warning("Inflight turn lock unavailable: %s", type(exc).__name__)

    try:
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
            scope=scope,
            client_turn_id=idemp_key,
        )
        if idemp_key and cache_key and isinstance(result, dict) and not result.get("cancelled"):
            await redis_set_str(
                redis_client,
                cache_key,
                json.dumps(result, default=str),
                ex=600,
            )
        return result
    finally:
        if inflight_key:
            await redis_delete(redis_client, inflight_key)


@router.get("/agents-and-models")
async def get_agents_and_models(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return specialist agent roster and dynamically unlocked LLM providers/models."""
    models_data = await list_available_models(db)
    settings_row = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    return {
        "agents": serialize_agents(),
        "rotationPolicy": settings_row.llmRotationPolicy if settings_row else "free_first_best",
        "agentModelOverrides": (settings_row.agentModelOverrides or {}) if settings_row else {},
        **models_data,
    }
