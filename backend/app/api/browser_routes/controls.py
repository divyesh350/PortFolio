"""Browser controls."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.providers import list_browser_provider_options
from app.browser.session_manager import (
    create_browser_session,
    send_session_command,
)
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.session import get_db_session

router = APIRouter()


class LaunchBrowserRequest(BaseModel):
    url: str
    provider: str = "docker_chromium"
    mode: str = "general"
    sessionKind: str = "general"
    goalPrompt: str = ""


class ControlBrowserRequest(BaseModel):
    action: str
    act: str | None = None
    target: str | None = None
    value: str | None = None
    submit: bool = False
    input: dict[str, Any] | None = None
    waitForAck: bool = False


@router.get("/providers/available")
async def get_available_providers(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    site: str = "",
    sessionKind: str = "general",
) -> dict[str, Any]:
    """List all 4 browser engines (Docker Chromium, Browserless, Anchor, Kernel) with AI recommendation."""
    return await list_browser_provider_options(db, site=site, session_kind=sessionKind)


@router.post("/launch", status_code=201)
async def launch_browser(
    payload: LaunchBrowserRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create and enqueue a live browser session on the chosen provider."""
    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = getattr(request.app.state, "redis", None)
    try:
        return await create_browser_session(
            db,
            redis_client,
            url=payload.url,
            provider=payload.provider,
            mode=payload.mode,
            session_kind=payload.sessionKind,
            goal_prompt=payload.goalPrompt,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/sessions/{session_id}/control")
async def control_browser_session(
    session_id: str,
    payload: ControlBrowserRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Send Take Over, Resume, Pause, Stop, input relay, or browser_act commands."""
    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = getattr(request.app.state, "redis", None)
    extra: dict[str, Any] = {}
    if payload.action.strip().lower() in ("submit", "approve_submit"):
        raise HTTPException(status_code=400, detail="Use the application approval card.")
    if payload.act:
        extra["act"] = payload.act
    if payload.target is not None:
        extra["target"] = payload.target
    if payload.value is not None:
        extra["value"] = payload.value
    if payload.submit:
        extra["submit"] = True
    if payload.input is not None:
        extra["input"] = payload.input

    return await send_session_command(
        db,
        redis_client,
        session_id,
        payload.action,
        extra,
        wait_for_ack=payload.waitForAck,
    )


@router.post("/sessions/{session_id}/capture-cookies")
async def capture_session_cookies(
    session_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Capture cookies from an active browser session into the portable encrypted Vault."""
    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = getattr(request.app.state, "redis", None)
    return await send_session_command(
        db,
        redis_client,
        session_id,
        "capture_cookies",
        wait_for_ack=True,
        timeout_sec=12.0,
    )
