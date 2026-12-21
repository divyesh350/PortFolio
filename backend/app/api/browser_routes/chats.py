"""Browser chats."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import desc, func, select

from app.api.browser_routes.shared import _ACTIVE_BROWSER_STATUSES, BROWSER_COPILOT_AGENT_ID
from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.browser.session_manager import (
    send_session_command,
)
from app.core.utils import get_redis, owned, resolve_account_scope
from app.db.models.jarvis import (
    BrowserSession,
    JarvisChatSession,
    JarvisMessage,
)

router = APIRouter()


class BrowserChatCreateRequest(BaseModel):
    title: str = "New Browser Chat"


class BrowserChatUpdateRequest(BaseModel):
    title: str | None = None
    pinned: bool | None = None
    archived: bool | None = None


def _serialize_browser_chat(
    s: JarvisChatSession,
    *,
    message_count: int = 0,
    browser_session_id: str | None = None,
    browser_session_status: str | None = None,
) -> dict[str, Any]:
    return {
        "id": s.id,
        "title": s.title,
        "agentId": s.agentId,
        "pinned": s.pinned,
        "archived": s.archived,
        "messageCount": message_count,
        "browserSessionId": browser_session_id,
        "browserSessionStatus": browser_session_status,
        "lastMessageAt": s.lastMessageAt.isoformat(),
        "createdAt": s.createdAt.isoformat(),
    }


@router.get("/chats")
async def list_browser_chats(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    """List Browser Copilot multi-chat threads with linked browser session status."""
    rows = (
        (
            await db.execute(
                select(JarvisChatSession)
                .where(
                    JarvisChatSession.tenantId == resolve_account_scope().tenant_id,
                    JarvisChatSession.ownerId == resolve_account_scope().owner_id,
                )
                .where(
                    JarvisChatSession.agentId == BROWSER_COPILOT_AGENT_ID,
                    JarvisChatSession.archived.is_(False),
                )
                .order_by(desc(JarvisChatSession.pinned), desc(JarvisChatSession.lastMessageAt))
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return []

    chat_ids = [r.id for r in rows]
    counts_rows = (
        await db.execute(
            select(JarvisMessage.sessionId, func.count(JarvisMessage.id))
            .where(JarvisMessage.sessionId.in_(chat_ids))
            .group_by(JarvisMessage.sessionId)
        )
    ).all()
    counts = {cid: int(cnt) for cid, cnt in counts_rows if cid}

    msgs = (
        (
            await db.execute(
                select(JarvisMessage)
                .where(
                    JarvisMessage.sessionId.in_(chat_ids),
                    JarvisMessage.role == "assistant",
                )
                .order_by(desc(JarvisMessage.createdAt))
            )
        )
        .scalars()
        .all()
    )
    linked_browser_ids: dict[str, str | None] = {}
    for m in msgs:
        if not m.sessionId or m.sessionId in linked_browser_ids:
            continue
        meta = m.metadataJson if isinstance(m.metadataJson, dict) else {}
        if "sessionId" in meta:
            raw_sid = meta.get("sessionId")
            linked_browser_ids[m.sessionId] = str(raw_sid) if raw_sid else None

    b_ids = [v for v in linked_browser_ids.values() if v]
    status_map: dict[str, str] = {}
    if b_ids:
        b_rows = (
            (
                await db.execute(
                    select(BrowserSession)
                    .where(*owned(BrowserSession))
                    .where(BrowserSession.id.in_(b_ids))
                )
            )
            .scalars()
            .all()
        )
        status_map = {b.id: b.status for b in b_rows}

    out: list[dict[str, Any]] = []
    for r in rows:
        bsid = linked_browser_ids.get(r.id)
        out.append(
            _serialize_browser_chat(
                r,
                message_count=counts.get(r.id, 0),
                browser_session_id=bsid,
                browser_session_status=status_map.get(bsid) if bsid else None,
            )
        )
    return out


@router.post("/chats", status_code=201)
async def create_browser_chat(
    payload: BrowserChatCreateRequest,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Create a new Browser Copilot chat thread."""
    clean_title = (payload.title or "").strip() or "New Browser Chat"
    chat = JarvisChatSession(
        tenantId=resolve_account_scope().tenant_id,
        ownerId=resolve_account_scope().owner_id,
        title=clean_title[:80],
        agentId=BROWSER_COPILOT_AGENT_ID,
    )
    db.add(chat)
    await db.commit()
    await db.refresh(chat)
    return _serialize_browser_chat(chat)


@router.patch("/chats/{chat_id}")
async def update_browser_chat(
    chat_id: str,
    payload: BrowserChatUpdateRequest,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Rename, pin, or archive a Browser Copilot chat thread."""
    chat = (
        await db.execute(
            select(JarvisChatSession)
            .where(
                JarvisChatSession.tenantId == resolve_account_scope().tenant_id,
                JarvisChatSession.ownerId == resolve_account_scope().owner_id,
            )
            .where(
                JarvisChatSession.id == chat_id,
                JarvisChatSession.agentId == BROWSER_COPILOT_AGENT_ID,
            )
        )
    ).scalar_one_or_none()
    if chat is None:
        raise HTTPException(status_code=404, detail="Browser chat not found")
    if payload.title is not None and payload.title.strip():
        chat.title = payload.title.strip()[:80]
    if payload.pinned is not None:
        chat.pinned = payload.pinned
    if payload.archived is not None:
        chat.archived = payload.archived
    await db.commit()
    await db.refresh(chat)
    return _serialize_browser_chat(chat)


@router.delete("/chats/{chat_id}")
async def delete_browser_chat(
    chat_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Delete a Browser Copilot chat thread, its messages, and any exclusive active browser session."""
    chat = (
        await db.execute(
            select(JarvisChatSession)
            .where(
                JarvisChatSession.tenantId == resolve_account_scope().tenant_id,
                JarvisChatSession.ownerId == resolve_account_scope().owner_id,
            )
            .where(
                JarvisChatSession.id == chat_id,
                JarvisChatSession.agentId == BROWSER_COPILOT_AGENT_ID,
            )
        )
    ).scalar_one_or_none()
    if chat is None:
        raise HTTPException(status_code=404, detail="Browser chat not found")

    last_assistant = (
        await db.execute(
            select(JarvisMessage)
            .where(
                JarvisMessage.sessionId == chat_id,
                JarvisMessage.role == "assistant",
            )
            .order_by(desc(JarvisMessage.createdAt))
            .limit(1)
        )
    ).scalar_one_or_none()
    linked_bsid: str | None = None
    if last_assistant and isinstance(last_assistant.metadataJson, dict):
        raw_bsid = last_assistant.metadataJson.get("sessionId")
        if raw_bsid:
            linked_bsid = str(raw_bsid)

    await db.delete(chat)
    await db.commit()

    if linked_bsid:
        bs_row = (
            await db.execute(
                select(BrowserSession)
                .where(*owned(BrowserSession))
                .where(
                    BrowserSession.id == linked_bsid,
                    BrowserSession.status.in_(_ACTIVE_BROWSER_STATUSES),
                )
            )
        ).scalar_one_or_none()
        if bs_row is not None:
            redis_client = get_redis(request)
            await send_session_command(db, redis_client, bs_row.id, "kill")

    return {"ok": True, "deletedId": chat_id, "stoppedSessionId": linked_bsid}


@router.get("/chats/{chat_id}/messages")
async def list_browser_chat_messages(
    chat_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    """Return chronological messages for one Browser Copilot chat thread."""
    chat = (
        await db.execute(
            select(JarvisChatSession)
            .where(
                JarvisChatSession.tenantId == resolve_account_scope().tenant_id,
                JarvisChatSession.ownerId == resolve_account_scope().owner_id,
            )
            .where(
                JarvisChatSession.id == chat_id,
                JarvisChatSession.agentId == BROWSER_COPILOT_AGENT_ID,
            )
        )
    ).scalar_one_or_none()
    if chat is None:
        raise HTTPException(status_code=404, detail="Browser chat not found")

    rows = (
        (
            await db.execute(
                select(JarvisMessage)
                .where(JarvisMessage.sessionId == chat_id)
                .order_by(JarvisMessage.createdAt.asc())
            )
        )
        .scalars()
        .all()
    )
    out: list[dict[str, Any]] = []
    for m in rows:
        meta = m.metadataJson if isinstance(m.metadataJson, dict) else {}
        out.append(
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "createdAt": m.createdAt.isoformat(),
                "needsInput": meta.get("needsInput"),
                "missingFields": meta.get("missingFields"),
                "actionExecuted": meta.get("actionExecuted"),
                "sessionId": meta.get("sessionId"),
                "sessionStatus": meta.get("sessionStatus"),
                "pendingUrl": meta.get("pendingUrl"),
                "pendingInstruction": meta.get("pendingInstruction"),
                "browserOptions": meta.get("browserOptions"),
            }
        )
    return out
