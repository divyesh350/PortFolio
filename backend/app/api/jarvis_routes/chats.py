"""JARVIS chats."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, resolve_account_scope
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
    JarvisProposal,
)
from app.rag.memory_service import forget_memories
from app.services.neural.listening import (
    ListeningSession,
    serialize_listening_state_from_session,
)
from app.services.orchestrator import run_neural_turn

router = APIRouter()


class MessageCreate(BaseModel):
    role: str
    content: str
    sessionId: str | None = None
    metadata: dict[str, Any] | None = None


class ChatSessionCreateRequest(BaseModel):
    title: str = Field(default="New Chat", min_length=1, max_length=120)
    agentId: str = Field(default="auto", min_length=1, max_length=40)
    isTemporary: bool = False
    memoryEnabled: bool = True


class ChatSessionUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    pinned: bool | None = None
    archived: bool | None = None
    agentId: str | None = Field(default=None, min_length=1, max_length=40)
    isTemporary: bool | None = None
    memoryEnabled: bool | None = None


def _serialize_session(s: JarvisChatSession, message_count: int = 0) -> dict[str, Any]:
    return {
        "id": s.id,
        "title": s.title,
        "agentId": s.agentId,
        "pinned": s.pinned,
        "archived": s.archived,
        "isTemporary": bool(getattr(s, "isTemporary", False)),
        "memoryEnabled": bool(getattr(s, "memoryEnabled", True)),
        "listeningState": serialize_listening_state_from_session(s),
        "messageCount": message_count,
        "lastMessageAt": s.lastMessageAt.isoformat(),
        "createdAt": s.createdAt.isoformat(),
    }


@router.get("/chat/sessions")
async def list_chat_sessions(
    admin: SignedInAdmin,
    db: DatabaseSession,
    include_archived: bool = Query(default=False, alias="includeArchived"),
) -> list[dict[str, Any]]:
    """List scoped JARVIS chat sessions ordered by pinned status and recent activity."""
    scope = resolve_account_scope(admin)
    stmt = select(JarvisChatSession).where(
        JarvisChatSession.tenantId == scope.tenant_id,
        JarvisChatSession.ownerId == scope.owner_id,
        JarvisChatSession.agentId != "browser_copilot",
    )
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
    return [_serialize_session(s, counts.get(s.id, 0)) for s in rows]


@router.post("/chat/sessions", status_code=201)
async def create_chat_session(
    payload: ChatSessionCreateRequest,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Create a new scoped JARVIS chat session."""
    scope = resolve_account_scope(admin)
    session = JarvisChatSession(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        title=payload.title.strip(),
        agentId=payload.agentId,
        isTemporary=payload.isTemporary,
        memoryEnabled=False if payload.isTemporary else payload.memoryEnabled,
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return _serialize_session(session, 0)


@router.patch("/chat/sessions/{session_id}")
async def update_chat_session(
    session_id: str,
    payload: ChatSessionUpdateRequest,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Rename, pin, archive, or update memory/agent settings on a scoped chat session."""
    scope = resolve_account_scope(admin)
    session = await db.get(JarvisChatSession, session_id)
    if (
        not session
        or getattr(session, "tenantId", "default") != scope.tenant_id
        or getattr(session, "ownerId", "default") != scope.owner_id
    ):
        raise HTTPException(status_code=404, detail="Chat session not found")
    if payload.title is not None:
        session.title = payload.title.strip()
    if payload.pinned is not None:
        session.pinned = payload.pinned
    if payload.archived is not None:
        session.archived = payload.archived
    if payload.agentId is not None:
        session.agentId = payload.agentId
    if payload.isTemporary is not None:
        session.isTemporary = payload.isTemporary
        if payload.isTemporary:
            session.memoryEnabled = False
    if payload.memoryEnabled is not None:
        session.memoryEnabled = False if session.isTemporary else payload.memoryEnabled
    await db.commit()
    await db.refresh(session)
    return _serialize_session(session)


@router.delete("/chat/sessions/{session_id}")
async def delete_chat_session(
    session_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Delete a scoped chat session, its messages, and tombstone its session memories."""
    scope = resolve_account_scope(admin)
    session = await db.get(JarvisChatSession, session_id)
    if (
        not session
        or getattr(session, "tenantId", "default") != scope.tenant_id
        or getattr(session, "ownerId", "default") != scope.owner_id
    ):
        raise HTTPException(status_code=404, detail="Chat session not found")
    await forget_memories(db, get_redis(request), scope=scope, session_id=session_id)
    await db.delete(session)
    await db.commit()
    return {"ok": True, "deletedId": session_id}


@router.post("/chat/sessions/{session_id}/listening/cancel")
async def cancel_listening_session(
    session_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Cancel active listening mode and clear pending requests for a scoped session."""
    scope = resolve_account_scope(admin)
    session = await db.get(JarvisChatSession, session_id)
    if (
        not session
        or getattr(session, "tenantId", "default") != scope.tenant_id
        or getattr(session, "ownerId", "default") != scope.owner_id
    ):
        raise HTTPException(status_code=404, detail="Chat session not found")
    mgr = ListeningSession(
        db,
        get_redis(request),
        scope=scope,
        session_id=session_id,
        is_temporary=bool(getattr(session, "isTemporary", False)),
        memory_enabled=bool(getattr(session, "memoryEnabled", True)),
    )
    current = await mgr.load()
    cancelled = mgr.build_cancelled(current)
    await mgr.save(cancelled, commit=True)
    return {
        "ok": True,
        "sessionId": session_id,
        "listeningState": cancelled.to_public_dict(),
    }


@router.post("/chat/sessions/{session_id}/listening/finish")
async def finish_listening_session(
    session_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Finish active listening mode via the standard orchestrator completion turn."""
    scope = resolve_account_scope(admin)
    session = await db.get(JarvisChatSession, session_id)
    if (
        not session
        or getattr(session, "tenantId", "default") != scope.tenant_id
        or getattr(session, "ownerId", "default") != scope.owner_id
    ):
        raise HTTPException(status_code=404, detail="Chat session not found")
    turn_result = await run_neural_turn(
        db,
        get_redis(request),
        prompt="done",
        session_id=session_id,
        save_messages=True,
        scope=scope,
    )
    return {
        "ok": True,
        "sessionId": session_id,
        **turn_result,
    }


@router.get("/messages")
async def list_messages(
    admin: SignedInAdmin,
    db: DatabaseSession,
    limit: int = Query(default=100, ge=1, le=500),
    before: datetime | None = None,
    session_id: str | None = Query(default=None, alias="sessionId"),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope(admin)
    query = select(JarvisMessage).order_by(desc(JarvisMessage.createdAt)).limit(limit)
    if session_id:
        sess = await db.get(JarvisChatSession, session_id)
        if (
            not sess
            or getattr(sess, "tenantId", "default") != scope.tenant_id
            or getattr(sess, "ownerId", "default") != scope.owner_id
        ):
            raise HTTPException(status_code=404, detail="Chat session not found")
        query = query.where(JarvisMessage.sessionId == session_id)
    else:
        scoped_sessions = select(JarvisChatSession.id).where(
            JarvisChatSession.tenantId == scope.tenant_id,
            JarvisChatSession.ownerId == scope.owner_id,
        )
        query = query.where(JarvisMessage.sessionId.in_(scoped_sessions))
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
                    JarvisProposal.id.in_(proposal_ids),
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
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
                "clientTurnId": getattr(m, "clientTurnId", None),
                "memoryStatus": getattr(m, "memoryStatus", None),
                "memoryReceipt": getattr(m, "memoryReceiptJson", None),
                "metadata": meta,
                "createdAt": m.createdAt.isoformat(),
            }
        )
    return result


@router.post("/messages")
async def create_message(
    payload: MessageCreate,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    session_id = getattr(payload, "sessionId", None)
    if session_id:
        owned_session = (
            await db.execute(
                select(JarvisChatSession.id).where(
                    JarvisChatSession.id == session_id,
                    JarvisChatSession.tenantId == scope.tenant_id,
                    JarvisChatSession.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if owned_session is None:
            raise HTTPException(status_code=404, detail="Chat session not found")
    msg = JarvisMessage(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        sessionId=session_id,
        role=payload.role,
        content=payload.content,
        metadataJson=payload.metadata,
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    return {
        "id": msg.id,
        "sessionId": msg.sessionId,
        "role": msg.role,
        "content": msg.content,
        "metadata": msg.metadataJson,
        "createdAt": msg.createdAt.isoformat(),
    }
