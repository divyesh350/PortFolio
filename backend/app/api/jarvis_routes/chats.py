"""Jarvis chats."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
    JarvisProposal,
)
from app.db.session import get_db_session

router = APIRouter()


class MessageCreate(BaseModel):
    role: str
    content: str
    metadata: dict[str, Any] | None = None


class ChatSessionCreateRequest(BaseModel):
    title: str = Field(default="New Chat", min_length=1, max_length=120)
    agentId: str = Field(default="auto", min_length=1, max_length=40)


class ChatSessionUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    pinned: bool | None = None
    archived: bool | None = None
    agentId: str | None = Field(default=None, min_length=1, max_length=40)


@router.get("/chat/sessions")
async def list_chat_sessions(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    include_archived: bool = Query(default=False, alias="includeArchived"),
) -> list[dict[str, Any]]:
    """List JARVIS chat sessions ordered by pinned status and recent activity."""
    stmt = select(JarvisChatSession).where(JarvisChatSession.agentId != "browser_copilot")
    if not include_archived:
        stmt = stmt.where(JarvisChatSession.archived.is_(False))
    rows = (
        (
            await db.execute(
                stmt.order_by(desc(JarvisChatSession.pinned), desc(JarvisChatSession.lastMessageAt))
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return []
    session_ids = [r.id for r in rows]
    counts_rows = (
        await db.execute(
            select(JarvisMessage.sessionId, func.count(JarvisMessage.id))
            .where(JarvisMessage.sessionId.in_(session_ids))
            .group_by(JarvisMessage.sessionId)
        )
    ).all()
    counts = {sid: int(cnt) for sid, cnt in counts_rows if sid}
    return [
        {
            "id": s.id,
            "title": s.title,
            "agentId": s.agentId,
            "pinned": s.pinned,
            "archived": s.archived,
            "messageCount": counts.get(s.id, 0),
            "lastMessageAt": s.lastMessageAt.isoformat(),
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/chat/sessions", status_code=201)
async def create_chat_session(
    payload: ChatSessionCreateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create a new JARVIS chat session."""
    session = JarvisChatSession(title=payload.title.strip(), agentId=payload.agentId)
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return {
        "id": session.id,
        "title": session.title,
        "agentId": session.agentId,
        "pinned": session.pinned,
        "archived": session.archived,
        "messageCount": 0,
        "lastMessageAt": session.lastMessageAt.isoformat(),
        "createdAt": session.createdAt.isoformat(),
    }


@router.patch("/chat/sessions/{session_id}")
async def update_chat_session(
    session_id: str,
    payload: ChatSessionUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Rename, pin, archive, or update default agent on a chat session."""
    session = await db.get(JarvisChatSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    if payload.title is not None:
        session.title = payload.title.strip()
    if payload.pinned is not None:
        session.pinned = payload.pinned
    if payload.archived is not None:
        session.archived = payload.archived
    if payload.agentId is not None:
        session.agentId = payload.agentId
    await db.commit()
    await db.refresh(session)
    return {
        "id": session.id,
        "title": session.title,
        "agentId": session.agentId,
        "pinned": session.pinned,
        "archived": session.archived,
        "lastMessageAt": session.lastMessageAt.isoformat(),
        "createdAt": session.createdAt.isoformat(),
    }


@router.delete("/chat/sessions/{session_id}")
async def delete_chat_session(
    session_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Delete a chat session and all of its messages."""
    session = await db.get(JarvisChatSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    await db.delete(session)
    await db.commit()
    return {"ok": True, "deletedId": session_id}


@router.get("/messages")
async def list_messages(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = None,
    session_id: str | None = Query(default=None, alias="sessionId"),
) -> list[dict[str, Any]]:
    query = select(JarvisMessage).order_by(desc(JarvisMessage.createdAt)).limit(limit)
    if session_id:
        query = query.where(JarvisMessage.sessionId == session_id)
    if before:
        query = query.where(JarvisMessage.createdAt < before)
    rows = (await db.execute(query)).scalars().all()

    proposal_ids: set[str] = set()
    for m in rows:
        meta = m.metadataJson if isinstance(m.metadataJson, dict) else None
        if not meta:
            continue
        for p in meta.get("proposals") or []:
            if isinstance(p, dict) and p.get("proposalId"):
                proposal_ids.add(str(p["proposalId"]))
        skill_sug = meta.get("skillSuggestion")
        if isinstance(skill_sug, dict) and skill_sug.get("proposalId"):
            proposal_ids.add(str(skill_sug["proposalId"]))

    live_statuses: dict[str, str] = {}
    if proposal_ids:
        status_rows = (
            await db.execute(
                select(JarvisProposal.id, JarvisProposal.status).where(
                    JarvisProposal.id.in_(proposal_ids)
                )
            )
        ).all()
        live_statuses = {pid: st for pid, st in status_rows}

    result: list[dict[str, Any]] = []
    for m in reversed(rows):  # Return oldest first
        meta = dict(m.metadataJson) if isinstance(m.metadataJson, dict) else m.metadataJson
        if isinstance(meta, dict) and live_statuses and isinstance(meta.get("proposals"), list):
            meta["proposals"] = [
                {
                    **p,
                    "status": live_statuses.get(str(p.get("proposalId")), p.get("status")),
                }
                if isinstance(p, dict)
                else p
                for p in meta["proposals"]
            ]
        result.append(
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "metadata": meta,
                "createdAt": m.createdAt.isoformat(),
            }
        )
    return result


@router.post("/messages")
async def create_message(
    payload: MessageCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    msg = JarvisMessage(
        role=payload.role,
        content=payload.content,
        metadataJson=payload.metadata,
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    return {
        "id": msg.id,
        "role": msg.role,
        "content": msg.content,
        "metadata": msg.metadataJson,
        "createdAt": msg.createdAt.isoformat(),
    }
