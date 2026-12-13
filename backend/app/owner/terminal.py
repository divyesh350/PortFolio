"""Owner HQ sandboxed terminal session API (Plane 3 only)."""

from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_owner
from app.core.security import OwnerSessionPayload
from app.core.utils import get_redis, redis_set_str
from app.db.models.base import new_id
from app.db.models.v15_flagship import OwnerTerminalSession
from app.db.session import get_db_session

router = APIRouter(tags=["owner-terminal"])

TICKET_TTL = 30


class TerminalSessionCreate(BaseModel):
    preset: str = Field(default="vault_shell", pattern="^(claude_code|codex|vault_shell|custom)$")


@router.get("/api/owner/terminal/sessions")
async def list_terminal_sessions(
    _: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(OwnerTerminalSession)
                .where(OwnerTerminalSession.status.in_(("active", "detached")))
                .order_by(OwnerTerminalSession.lastActivityAt.desc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "sessions": [
            {
                "id": r.id,
                "tmuxName": r.tmuxName,
                "preset": r.preset,
                "status": r.status,
            }
            for r in rows
        ]
    }


@router.post("/api/owner/terminal/sessions")
async def create_terminal_session(
    payload: TerminalSessionCreate,
    request: Request,
    _: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    redis_client = get_redis(request)
    existing = (
        (
            await db.execute(
                select(OwnerTerminalSession).where(OwnerTerminalSession.status == "active")
            )
        )
        .scalars()
        .all()
    )
    if len(existing) >= 4:
        raise HTTPException(status_code=429, detail="Max 4 terminal tabs")
    idx = len(existing) + 1
    tmux_name = f"jarvis-hq-{idx}"
    row = OwnerTerminalSession(
        id=new_id(),
        tmuxName=tmux_name,
        preset=payload.preset,
        status="active",
    )
    db.add(row)
    await db.commit()
    nonce = secrets.token_hex(12)
    await redis_set_str(
        redis_client,
        f"owner:hq:terminal:ticket:{nonce}",
        row.id,
        ex=TICKET_TTL,
    )
    return {
        "sessionId": row.id,
        "tmuxName": tmux_name,
        "wsTicket": nonce,
        "wsPath": f"/ws/owner/terminal/{row.id}",
        "ticketExpiresAt": (datetime.now(UTC) + timedelta(seconds=TICKET_TTL)).isoformat(),
    }


@router.delete("/api/owner/terminal/sessions/{session_id}")
async def close_terminal_session(
    session_id: str,
    _: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    row = await db.get(OwnerTerminalSession, session_id)
    if row is None:
        raise HTTPException(status_code=404, detail="not found")
    row.status = "closed"
    row.closedAt = datetime.now(UTC)
    await db.commit()
    return {"ok": True}
