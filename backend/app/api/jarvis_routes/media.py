"""JARVIS media."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis
from app.services.media_controller import (
    get_media_state,
    handle_media_intent,
    persist_media_state,
)

router = APIRouter()


class MediaStatePatchRequest(BaseModel):
    status: str | None = None
    volume: int | None = None
    muted: bool | None = None
    progressSec: float | None = None
    durationSec: float | None = None
    autoplayBlocked: bool | None = None
    lastEvent: str | None = None
    currentIndex: int | None = None
    sessionId: str | None = None


class MediaCommandRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=300)
    sessionId: str | None = None


@router.get("/media")
async def get_shared_media_state(
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
    sessionId: str | None = None,
) -> dict[str, Any]:
    """Return shared media player state across chat, voice, and UI bar."""
    return await get_media_state(db, get_redis(request), session_id=sessionId)


@router.post("/media/state")
async def update_shared_media_state(
    payload: MediaStatePatchRequest,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Sync real frontend player events (play/pause/progress/volume/autoplay) back into Redis."""
    redis_client = get_redis(request)
    cur = await get_media_state(db, redis_client, session_id=payload.sessionId)
    patch = payload.model_dump(exclude_none=True, exclude={"sessionId"})
    if "currentIndex" in patch and isinstance(cur.get("queue"), list):
        q = cur["queue"]
        idx = int(patch["currentIndex"])
        if 0 <= idx < len(q):
            patch["currentTrack"] = q[idx]
    return await persist_media_state(
        db, redis_client, {**cur, **patch}, session_id=payload.sessionId
    )


@router.post("/media/command")
async def run_media_command(
    payload: MediaCommandRequest,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Execute a natural-language or control media command and return updated state."""
    res = await handle_media_intent(
        db,
        get_redis(request),
        prompt=payload.command,
        session_id=payload.sessionId,
    )
    if res is None:
        return {"ok": False, "reply": "Command not recognized as a media action."}
    return {"ok": True, **res}
