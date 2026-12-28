"""Compose browser endpoints. Preserve public imports used by existing clients."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select

from app.api.browser_routes.chats import BrowserChatCreateRequest as BrowserChatCreateRequest
from app.api.browser_routes.chats import BrowserChatUpdateRequest as BrowserChatUpdateRequest
from app.api.browser_routes.chats import create_browser_chat as create_browser_chat
from app.api.browser_routes.chats import delete_browser_chat as delete_browser_chat
from app.api.browser_routes.chats import list_browser_chat_messages as list_browser_chat_messages
from app.api.browser_routes.chats import list_browser_chats as list_browser_chats
from app.api.browser_routes.chats import router as chats_router
from app.api.browser_routes.chats import update_browser_chat as update_browser_chat
from app.api.browser_routes.configuration import router as configuration_router
from app.api.browser_routes.connections import router as connections_router
from app.api.browser_routes.controls import router as controls_router
from app.api.browser_routes.jobs import router as jobs_router
from app.api.browser_routes.profile import CandidateProfileUpdate as CandidateProfileUpdate
from app.api.browser_routes.profile import router as profile_router
from app.api.browser_routes.sessions import router as sessions_router
from app.api.browser_routes.shared import BROWSER_COPILOT_AGENT_ID, logger
from app.api.browser_routes.stream import get_browser_session_frame as get_browser_session_frame
from app.api.browser_routes.stream import router as stream_router
from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.api.personal_chrome import (
    DesktopRequest,
    chrome_status,
    desktop_request,
    pairing_code,
    personal_turn,
    revoke,
)
from app.browser.copilot import run_browser_copilot_turn
from app.core.utils import get_redis
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
)

router = APIRouter(prefix="/api/browser", tags=["browser"])
router.include_router(sessions_router)
router.include_router(configuration_router)
router.include_router(connections_router)
router.include_router(controls_router)
router.include_router(stream_router)
router.include_router(chats_router)
router.include_router(profile_router)
router.include_router(jobs_router)


class CopilotTurnRequest(BaseModel):
    message: str
    chatId: str | None = None
    sessionId: str | None = None
    provider: str | None = None
    pendingUrl: str | None = None
    pendingInstruction: str | None = None
    history: list[dict[str, str]] = []


@router.get("/personal-chrome/status")
async def desktop_status(request: Request, user: SignedInAdmin):
    if request.headers.get("sec-fetch-site") not in (None, "same-origin"):
        raise HTTPException(403, "Use JARVIS.")
    return await chrome_status(get_redis(request), user)


@router.post("/personal-chrome/code")
async def desktop_code(request: Request, user: SignedInAdmin):
    if request.headers.get("sec-fetch-site") != "same-origin":
        raise HTTPException(403, "Use JARVIS.")
    return await pairing_code(get_redis(request), user)


@router.post("/personal-chrome/revoke")
async def desktop_revoke(request: Request, user: SignedInAdmin):
    if request.headers.get("sec-fetch-site") != "same-origin":
        raise HTTPException(403, "Use JARVIS.")
    return await revoke(get_redis(request), user)


@router.post("/personal-chrome")
async def desktop_bridge(
    payload: DesktopRequest,
    request: Request,
    user: SignedInAdmin,
) -> dict[str, Any]:
    if (
        request.headers.get("x-jarvis-desktop") != "1"
        or request.headers.get("sec-fetch-site") != "same-origin"
    ):
        raise HTTPException(403, "Use the extension from your JARVIS tab.")
    return await desktop_request(get_redis(request), user, payload)


@router.post("/copilot")
async def browser_copilot_turn(
    payload: CopilotTurnRequest,
    request: Request,
    user: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Execute natural-language browser instructions or ask for missing details."""
    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = get_redis(request)

    chat: JarvisChatSession | None = None
    if payload.chatId:
        chat = (
            await db.execute(
                select(JarvisChatSession).where(
                    JarvisChatSession.id == payload.chatId,
                    JarvisChatSession.agentId == BROWSER_COPILOT_AGENT_ID,
                )
            )
        ).scalar_one_or_none()
        if chat is None:
            raise HTTPException(status_code=404, detail="Browser chat not found")

    try:
        result = await personal_turn(redis_client, user, payload.message)
        if result is None:
            result = await run_browser_copilot_turn(
                db,
                redis_client,
                message=payload.message,
                session_id=payload.sessionId,
                provider=payload.provider,
                pending_url=payload.pendingUrl,
                pending_instruction=payload.pendingInstruction,
                history=payload.history,
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Browser copilot turn failed unexpectedly: %s", exc)
        err_msg = str(exc).strip() or exc.__class__.__name__
        raise HTTPException(
            status_code=500, detail=f"Browser copilot failed: {err_msg[:180]}"
        ) from exc

    if chat is not None and not result.get("cancelled"):
        user_msg = JarvisMessage(
            sessionId=chat.id,
            role="user",
            content=payload.message.strip(),
        )
        assistant_meta = {
            k: result.get(k)
            for k in (
                "sessionId",
                "sessionStatus",
                "needsInput",
                "missingFields",
                "actionExecuted",
                "pendingUrl",
                "pendingInstruction",
                "browserOptions",
            )
            if k in result
        }
        assistant_msg = JarvisMessage(
            sessionId=chat.id,
            role="assistant",
            content=str(result.get("reply") or ""),
            metadataJson=assistant_meta,
        )
        db.add(user_msg)
        db.add(assistant_msg)
        chat.lastMessageAt = datetime.now(UTC)
        if chat.title in ("New Chat", "New Browser Chat") and payload.message.strip():
            clean_title = " ".join(payload.message.strip().split())
            chat.title = clean_title[:42] + ("…" if len(clean_title) > 42 else "")
        await db.commit()
        result["chatId"] = chat.id
        result["chatTitle"] = chat.title

    return result
