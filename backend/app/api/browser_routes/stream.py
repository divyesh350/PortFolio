"""Browser stream."""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.browser_routes.sessions import serialize_session
from app.browser.live_media import receive_video
from app.browser.session_manager import (
    browser_frames_channel,
    browser_latest_frame_key,
)
from app.core.auth import get_current_admin, require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import redis_get_str
from app.db.models.jarvis import (
    BrowserSession,
)
from app.db.session import get_db_session

router = APIRouter()


@router.get("/sessions/{session_id}/video")
async def watch_browser_video(
    session_id: str,
    request: Request,
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if not row or row.status not in {"running", "takeover", "review", "paused"}:
        raise HTTPException(404, "Browser inactive")
    if (row.providerUsed or row.provider) not in {
        "docker",
        "docker_chromium",
        "local",
        "local_indian_ip",
    }:
        raise HTTPException(409, "Provider supports preview only")
    redis = getattr(request.app.state, "redis", None)
    if redis is None:
        raise HTTPException(503, "Media transport offline")
    await db.close()

    async def video() -> AsyncIterator[bytes]:
        loop = asyncio.get_running_loop()
        check = loop.time() + 5
        async with contextlib.aclosing(receive_video(redis, session_id)) as chunks:
            async for data in chunks:
                if loop.time() >= check:
                    current = await get_current_admin(request)
                    if current is None or current.sid != admin.sid:
                        break
                    check = loop.time() + 5
                yield data

    return StreamingResponse(
        video(),
        media_type="video/mp4",
        headers={
            "Cache-Control": "private, no-store, no-transform",
            "X-Accel-Buffering": "no",
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    )


@router.get("/sessions/{session_id}/stream")
async def stream_browser_session(
    session_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    """Stream live CDP screencast JPEG frames & step logs over SSE."""
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        raise HTTPException(status_code=404, detail="Session not found")

    if await request.is_disconnected():
        return StreamingResponse(iter(()), media_type="text/event-stream")
    redis_client = getattr(request.app.state, "redis", None)
    latest_b64 = await redis_get_str(redis_client, browser_latest_frame_key(session_id))

    async def gen() -> AsyncIterator[str]:
        init_payload = {
            "type": "snapshot",
            "session": serialize_session(session_row),
            "imageBase64": latest_b64,
        }
        yield f"event: snapshot\ndata: {json.dumps(init_payload)}\n\n"
        if redis_client is None:
            return
        pubsub = redis_client.pubsub()
        await pubsub.subscribe(browser_frames_channel(session_id))
        try:
            while True:
                if await request.is_disconnected():
                    break
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if msg and isinstance(msg.get("data"), str):
                    yield f"event: frame\ndata: {msg['data']}\n\n"
                else:
                    yield ": ping\n\n"
                    await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
        finally:
            with contextlib.suppress(Exception):
                await pubsub.unsubscribe(browser_frames_channel(session_id))
                await pubsub.aclose()

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/sessions/{session_id}/frame")
async def get_browser_session_frame(
    session_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return latest JPEG frame + status/steps for polling fallback when SSE is idle."""
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        raise HTTPException(status_code=404, detail="Session not found")

    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = getattr(request.app.state, "redis", None)
    query_params = getattr(request, "query_params", None)
    metadata_only = query_params.get("metadata") == "1" if query_params is not None else False
    latest_b64 = (
        None
        if metadata_only
        else await redis_get_str(redis_client, browser_latest_frame_key(session_id))
    )

    return {
        "sessionId": session_row.id,
        "status": session_row.status,
        "stage": session_row.stage,
        "sourceUrl": session_row.sourceUrl,
        "targetUrl": session_row.targetUrl,
        "stepLogJson": session_row.stepLogJson,
        "imageBase64": latest_b64,
        "submitProposalId": session_row.submitProposalId,
        "applicationReview": session_row.fieldSummaryJson
        if session_row.status in ("review", "takeover")
        else None,
    }
