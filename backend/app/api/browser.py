"""
File: browser.py
Description: Browser Automation endpoints (single-user).

Routes:
    - GET  /api/browser/sessions              - List browser sessions
    - POST /api/browser/sessions              - Create browser session
    - GET  /api/browser/sessions/{id}         - Get session details
    - GET  /api/browser/sites                 - List site configs
    - POST /api/browser/sites                 - Create/update site config
    - GET  /api/browser/providers             - List provider configs
    - POST /api/browser/providers             - Create/update provider config
    - GET  /api/browser/connections           - List site connections
    - GET  /api/browser/vault                 - List vault entries

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import desc, func, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.personal_chrome import DesktopRequest, desktop_request, personal_turn
from app.browser.copilot import run_browser_copilot_turn
from app.browser.live_media import receive_video
from app.browser.providers import list_browser_provider_options
from app.browser.session_manager import (
    browser_frames_channel,
    browser_latest_frame_key,
    create_browser_session,
    send_session_command,
    store_cookies_in_vault,
)
from app.core.auth import get_current_admin, require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import redis_get_str
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    BrowserSiteConfig,
    JarvisChatSession,
    JarvisMessage,
    SessionVaultEntry,
    SiteConnection,
)
from app.db.session import get_db_session
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
    serialize_candidate_profile,
)
from app.services.job_workflow import (
    assess_candidate_readiness,
    discover_and_rank_jobs,
    list_tracked_jobs,
    prepare_job_application_draft,
    serialize_job_application,
    update_job_status,
)

router = APIRouter(prefix="/api/browser", tags=["browser"])
logger = logging.getLogger(__name__)
BROWSER_COPILOT_AGENT_ID = "browser_copilot"
_ACTIVE_BROWSER_STATUSES = ("queued", "running", "paused", "takeover", "review")


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------


class SessionCreate(BaseModel):
    provider: str
    site: str
    sourceUrl: str | None = None
    targetUrl: str | None = None
    mode: str | None = None
    sessionKind: str = "general"
    executionMode: str = "cdp"
    profileName: str | None = None


class SessionUpdate(BaseModel):
    status: str | None = None
    stage: str | None = None
    endedAt: datetime | None = None
    errorKind: str | None = None
    lastScreenshotKey: str | None = None
    proofKey: str | None = None
    stepLogJson: dict[str, Any] | None = None
    fieldSummaryJson: dict[str, Any] | None = None


class SiteConfigCreate(BaseModel):
    site: str
    mode: str = "off"
    dailyCap: int = 5
    provider: str = "browserless"
    profileName: str | None = None


class SiteConfigUpdate(BaseModel):
    mode: str | None = None
    dailyCap: int | None = None
    provider: str | None = None
    profileName: str | None = None
    riskAckAt: datetime | None = None
    autoPausedAt: datetime | None = None
    autoPauseReason: str | None = None


class ProviderConfigCreate(BaseModel):
    provider: str
    enabled: bool = True
    priority: int = 100
    monthlyBudgetMicros: int = 5_000_000


class ProviderConfigUpdate(BaseModel):
    enabled: bool | None = None
    priority: int | None = None
    monthlyBudgetMicros: int | None = None
    metadataJson: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------


def serialize_session(s: BrowserSession) -> dict[str, Any]:
    return {
        "id": s.id,
        "provider": s.provider,
        "providerUsed": s.providerUsed,
        "site": s.site,
        "sourceUrl": s.sourceUrl,
        "targetUrl": s.targetUrl,
        "mode": s.mode,
        "sessionKind": s.sessionKind,
        "obsidianNotePath": s.obsidianNotePath,
        "executionMode": s.executionMode,
        "externalSessionId": s.externalSessionId,
        "costMicros": s.costMicros,
        "siteConnectionId": s.siteConnectionId,
        "status": s.status,
        "stage": s.stage,
        "profileName": s.profileName,
        "planProposalId": s.planProposalId,
        "submitProposalId": s.submitProposalId,
        "lastScreenshotKey": s.lastScreenshotKey,
        "proofKey": s.proofKey,
        "errorKind": s.errorKind,
        "unitsEstimate": s.unitsEstimate,
        "stepLogJson": s.stepLogJson,
        "fieldSummaryJson": s.fieldSummaryJson,
        "startedAt": s.startedAt.isoformat(),
        "endedAt": s.endedAt.isoformat() if s.endedAt else None,
    }


def serialize_site_config(c: BrowserSiteConfig) -> dict[str, Any]:
    return {
        "site": c.site,
        "mode": c.mode,
        "dailyCap": c.dailyCap,
        "provider": c.provider,
        "profileName": c.profileName,
        "riskAckAt": c.riskAckAt.isoformat() if c.riskAckAt else None,
        "autoPausedAt": c.autoPausedAt.isoformat() if c.autoPausedAt else None,
        "autoPauseReason": c.autoPauseReason,
    }


def serialize_provider_config(p: BrowserProviderConfig) -> dict[str, Any]:
    return {
        "id": p.id,
        "provider": p.provider,
        "enabled": p.enabled,
        "priority": p.priority,
        "monthlyBudgetMicros": p.monthlyBudgetMicros,
        "spentMicros": p.spentMicros,
        "monthKey": p.monthKey,
        "lastLatencyMs": p.lastLatencyMs,
        "lastFailureAt": p.lastFailureAt.isoformat() if p.lastFailureAt else None,
        "breakerUntil": p.breakerUntil.isoformat() if p.breakerUntil else None,
        "failureCount": p.failureCount,
        "metadataJson": p.metadataJson,
    }


def serialize_connection(c: SiteConnection) -> dict[str, Any]:
    return {
        "id": c.id,
        "site": c.site,
        "loginState": c.loginState,
        "authMode": c.authMode,
        "accountLabel": c.accountLabel,
        "providerName": c.providerName,
        "profileName": c.profileName,
        "lastVerifiedAt": c.lastVerifiedAt.isoformat() if c.lastVerifiedAt else None,
        "expiresAt": c.expiresAt.isoformat() if c.expiresAt else None,
        "lastHealthCheckAt": c.lastHealthCheckAt.isoformat() if c.lastHealthCheckAt else None,
        "lastError": c.lastError,
    }


def serialize_vault_entry(v: SessionVaultEntry) -> dict[str, Any]:
    return {
        "id": v.id,
        "site": v.site,
        "siteConnectionId": v.siteConnectionId,
        "domainFilter": v.domainFilter,
        "cookieCount": v.cookieCount,
        "payloadBytes": v.payloadBytes,
        "expiresAt": v.expiresAt.isoformat(),
        "revokedAt": v.revokedAt.isoformat() if v.revokedAt else None,
        "lastUsedAt": v.lastUsedAt.isoformat() if v.lastUsedAt else None,
    }


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


@router.get("/sessions")
async def list_sessions(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    site: str | None = None,
    status: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = select(BrowserSession).order_by(desc(BrowserSession.startedAt)).limit(limit)
    if site:
        query = query.where(BrowserSession.site == site)
    if status:
        query = query.where(BrowserSession.status == status)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_session(r) for r in rows]


@router.post("/sessions", status_code=201)
async def create_session(
    payload: SessionCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    session = BrowserSession(
        provider=payload.provider,
        site=payload.site,
        sourceUrl=payload.sourceUrl,
        targetUrl=payload.targetUrl,
        mode=payload.mode,
        sessionKind=payload.sessionKind,
        executionMode=payload.executionMode,
        profileName=payload.profileName,
        status="pending",
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return serialize_session(session)


@router.get("/sessions/{session_id}")
async def get_session(
    session_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    session = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return serialize_session(session)


@router.patch("/sessions/{session_id}")
async def update_session(
    session_id: str,
    payload: SessionUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    session = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(session, field, val)
    await db.commit()
    await db.refresh(session)
    return serialize_session(session)


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    session = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    await db.delete(session)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Site Configs
# ---------------------------------------------------------------------------


@router.get("/sites")
async def list_site_configs(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(BrowserSiteConfig).order_by(BrowserSiteConfig.site.asc())))
        .scalars()
        .all()
    )
    return [serialize_site_config(r) for r in rows]


@router.post("/sites")
async def upsert_site_config(
    payload: SiteConfigCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    config = (
        await db.execute(select(BrowserSiteConfig).where(BrowserSiteConfig.site == payload.site))
    ).scalar_one_or_none()
    if config:
        for field, val in payload.model_dump(exclude_unset=True).items():
            setattr(config, field, val)
    else:
        config = BrowserSiteConfig(**payload.model_dump())
        db.add(config)
    await db.commit()
    await db.refresh(config)
    return serialize_site_config(config)


@router.patch("/sites/{site}")
async def update_site_config(
    site: str,
    payload: SiteConfigUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    config = (
        await db.execute(select(BrowserSiteConfig).where(BrowserSiteConfig.site == site))
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Site config not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(config, field, val)
    await db.commit()
    await db.refresh(config)
    return serialize_site_config(config)


@router.delete("/sites/{site}")
async def delete_site_config(
    site: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    config = (
        await db.execute(select(BrowserSiteConfig).where(BrowserSiteConfig.site == site))
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Site config not found")
    await db.delete(config)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Provider Configs
# ---------------------------------------------------------------------------


@router.get("/providers")
async def list_provider_configs(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(BrowserProviderConfig).order_by(BrowserProviderConfig.priority.asc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_provider_config(r) for r in rows]


@router.post("/providers")
async def upsert_provider_config(
    payload: ProviderConfigCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(BrowserProviderConfig.provider == payload.provider)
        )
    ).scalar_one_or_none()
    if config:
        for field, val in payload.model_dump(exclude_unset=True).items():
            setattr(config, field, val)
    else:
        config = BrowserProviderConfig(**payload.model_dump())
        db.add(config)
    await db.commit()
    await db.refresh(config)
    return serialize_provider_config(config)


@router.patch("/providers/{provider}")
async def update_provider_config(
    provider: str,
    payload: ProviderConfigUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(BrowserProviderConfig.provider == provider)
        )
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Provider config not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(config, field, val)
    await db.commit()
    await db.refresh(config)
    return serialize_provider_config(config)


@router.delete("/providers/{provider}")
async def delete_provider_config(
    provider: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(BrowserProviderConfig.provider == provider)
        )
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Provider config not found")
    await db.delete(config)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Site Connections
# ---------------------------------------------------------------------------


@router.get("/connections")
async def list_connections(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(SiteConnection).order_by(SiteConnection.site.asc())))
        .scalars()
        .all()
    )
    return [serialize_connection(r) for r in rows]


@router.get("/connections/{site}")
async def get_connection(
    site: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    conn = (
        await db.execute(select(SiteConnection).where(SiteConnection.site == site))
    ).scalar_one_or_none()
    if not conn:
        raise HTTPException(status_code=404, detail="Connection not found")
    return serialize_connection(conn)


# ---------------------------------------------------------------------------
# Vault Entries
# ---------------------------------------------------------------------------


@router.get("/vault")
async def list_vault_entries(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    site: str | None = None,
) -> list[dict[str, Any]]:
    query = select(SessionVaultEntry).order_by(desc(SessionVaultEntry.createdAt))
    if site:
        query = query.where(SessionVaultEntry.site == site)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_vault_entry(r) for r in rows]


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


class CookieImportRequest(BaseModel):
    site: str
    domainFilter: str = ""
    cookies: list[dict[str, Any]]
    accountLabel: str | None = None
    sourceBrowser: str = "desktop_browser"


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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    """List Browser Copilot multi-chat threads with linked browser session status."""
    rows = (
        (
            await db.execute(
                select(JarvisChatSession)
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
            (await db.execute(select(BrowserSession).where(BrowserSession.id.in_(b_ids))))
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create a new Browser Copilot chat thread."""
    clean_title = (payload.title or "").strip() or "New Browser Chat"
    chat = JarvisChatSession(title=clean_title[:80], agentId=BROWSER_COPILOT_AGENT_ID)
    db.add(chat)
    await db.commit()
    await db.refresh(chat)
    return _serialize_browser_chat(chat)


@router.patch("/chats/{chat_id}")
async def update_browser_chat(
    chat_id: str,
    payload: BrowserChatUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Rename, pin, or archive a Browser Copilot chat thread."""
    chat = (
        await db.execute(
            select(JarvisChatSession).where(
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Delete a Browser Copilot chat thread, its messages, and any exclusive active browser session."""
    chat = (
        await db.execute(
            select(JarvisChatSession).where(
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
                select(BrowserSession).where(
                    BrowserSession.id == linked_bsid,
                    BrowserSession.status.in_(_ACTIVE_BROWSER_STATUSES),
                )
            )
        ).scalar_one_or_none()
        if bs_row is not None:
            redis_client = getattr(request.app.state, "redis", None)
            await send_session_command(db, redis_client, bs_row.id, "kill")

    return {"ok": True, "deletedId": chat_id, "stoppedSessionId": linked_bsid}


@router.get("/chats/{chat_id}/messages")
async def list_browser_chat_messages(
    chat_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    """Return chronological messages for one Browser Copilot chat thread."""
    chat = (
        await db.execute(
            select(JarvisChatSession).where(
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


class CopilotTurnRequest(BaseModel):
    message: str
    chatId: str | None = None
    sessionId: str | None = None
    provider: str | None = None
    pendingUrl: str | None = None
    pendingInstruction: str | None = None
    history: list[dict[str, str]] = []


@router.post("/personal-chrome")
async def desktop_bridge(
    payload: DesktopRequest,
    request: Request,
    user: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    if (
        request.headers.get("x-jarvis-desktop") != "1"
        or request.headers.get("sec-fetch-site") != "same-origin"
    ):
        raise HTTPException(403, "Use the extension from your JARVIS tab.")
    return await desktop_request(getattr(request.app.state, "redis", None), user, payload)


@router.post("/copilot")
async def browser_copilot_turn(
    payload: CopilotTurnRequest,
    request: Request,
    user: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Execute natural-language browser instructions or ask for missing details."""
    if await request.is_disconnected():
        return {"cancelled": True, "reply": ""}
    redis_client = getattr(request.app.state, "redis", None)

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


@router.post("/vault/import", status_code=201)
async def import_vault_cookies(
    payload: CookieImportRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Import cookies captured from user's own desktop browser into the portable Session Vault."""
    return await store_cookies_in_vault(
        db,
        site=payload.site,
        domain_filter=payload.domainFilter or payload.site,
        cookies=payload.cookies,
        provider_name=payload.sourceBrowser,
        account_label=payload.accountLabel,
    )


@router.delete("/vault/{entry_id}")
async def revoke_vault_entry(
    entry_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    entry = (
        await db.execute(select(SessionVaultEntry).where(SessionVaultEntry.id == entry_id))
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Vault entry not found")
    entry.revokedAt = datetime.now(UTC)
    await db.commit()
    return {"success": True}


@router.post("/candidate-profile/resume")
async def preview_resume(
    file: UploadFile,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    from app.services.career_resume import LIMIT, review_resume

    return await review_resume(db, await file.read(LIMIT + 1))


@router.get("/candidate-profile")
async def get_candidate_profile(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    try:
        prof = await get_or_create_candidate_profile(db)
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) not in {"42703", "42P01"}:
            raise
        logger.error(
            "Candidate profile schema incomplete. Check Prisma migrations on the active database."
        )
        raise HTTPException(503, "Candidate profile requires a database migration.") from exc
    return serialize_candidate_profile(prof)


class CandidateProfileUpdate(BaseModel):
    fullName: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    linkedinUrl: str | None = None
    githubUrl: str | None = None
    portfolioUrl: str | None = None
    yearsExperience: int | None = Field(default=None, ge=0, le=2_147_483_647)
    currentTitle: str | None = None
    noticePeriod: str | None = None
    expectedSalary: str | None = None
    workAuthorization: str | None = None
    targetRoles: list[str] = Field(default_factory=list)
    preferredLocations: list[str] = Field(default_factory=list)
    workModes: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    targetSalaryMin: int | None = Field(default=None, ge=0, le=2_147_483_647)
    targetSalaryCurrency: str = "INR"
    customAnswersJson: dict[str, Any] | None = None
    version: int = Field(default=1, ge=1)

    @field_validator("targetRoles", "preferredLocations", "workModes", "skills", mode="before")
    @classmethod
    def split_preferences(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return value

    @field_validator("yearsExperience", "targetSalaryMin", mode="before")
    @classmethod
    def normalize_number(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("Enter a whole number")
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("targetSalaryMin", mode="before")
    @classmethod
    def allow_grouped_salary(cls, value: Any) -> Any:
        if isinstance(value, str) and re.fullmatch(
            r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,2}(?:,[0-9]{2})+,[0-9]{3})",
            value.strip(),
        ):
            return value.replace(",", "")
        return value


@router.put("/candidate-profile")
async def update_candidate_profile(
    payload: CandidateProfileUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    prof = await get_or_create_candidate_profile(db, for_update=True)
    if prof.version != payload.version:
        raise HTTPException(
            status_code=409,
            detail="Profile has been modified by another session. Please refresh and try again.",
        )
    for field, value in payload.model_dump(exclude_unset=True, exclude={"version"}).items():
        setattr(prof, field, value)
    prof.version += 1
    saved = serialize_candidate_profile(prof)
    await db.commit()
    return saved


class JobDiscoverRequest(BaseModel):
    role: str | None = None
    location: str | None = None
    limit: int = 8


class JobDraftRequest(BaseModel):
    jobUrl: str | None = None


class JobStatusUpdateRequest(BaseModel):
    status: str | None = None
    notes: str | None = None
    followUpDays: int | None = None
    coverNote: str | None = None


@router.get("/jobs/scout")
@router.put("/jobs/scout")
async def job_scout_settings(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    enabled: bool | None = None,
) -> dict[str, Any]:
    client = getattr(request.app.state, "redis", None)
    if client is None:
        raise HTTPException(status_code=503, detail="Scheduling unavailable")
    key = "jarvis:scout"
    if request.method == "PUT":
        if enabled is None:
            raise HTTPException(status_code=422, detail="Choose enabled or paused")
        await client.set(key, "1" if enabled else "0")
    last = await client.get(f"{key}:last")
    return {
        "enabled": await client.get(key) in ("1", b"1"),
        "last": last.decode() if isinstance(last, bytes) else last,
    }


@router.get("/jobs")
async def list_jobs_endpoint(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status: str | None = None,
    limit: int = 40,
) -> dict[str, Any]:
    """List tracked job applications along with candidate profile/resume readiness."""
    try:
        readiness = await assess_candidate_readiness(db)
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) not in {"42703", "42P01"}:
            raise
        # A missing profile migration must not hide existing tracked jobs.
        await db.rollback()
        logger.error("Job readiness schema incomplete. Check migrations on the active database.")
        return {
            "jobs": await list_tracked_jobs(db, status=status, limit=limit),
            "readiness": None,
            "readinessError": "Profile unavailable. Check database migrations before applying.",
        }
    jobs = await list_tracked_jobs(db, status=status, limit=limit)
    return {
        "jobs": jobs,
        "readiness": {
            "readyForDiscovery": readiness["readyForDiscovery"],
            "readyForDrafting": readiness["readyForDrafting"],
            "missingCoreFields": readiness["missingCoreFields"],
            "missingPreferenceFields": readiness["missingPreferenceFields"],
            "resumeVersion": readiness["resume"]["version"],
            "skills": readiness["skills"],
        },
    }


@router.post("/jobs/discover")
async def discover_jobs_endpoint(
    payload: JobDiscoverRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Discover and explainably rank matching jobs using verified profile and resume."""
    return await discover_and_rank_jobs(
        db,
        role_query=payload.role,
        location_query=payload.location,
        limit=payload.limit,
    )


@router.post("/jobs/{job_id}/draft")
async def draft_job_endpoint(
    job_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Prepare a verified application draft without external submission."""
    return await prepare_job_application_draft(db, job_id=job_id)


@router.post("/jobs/draft-url")
async def draft_job_by_url_endpoint(
    payload: JobDraftRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Prepare an application draft directly from a job URL."""
    return await prepare_job_application_draft(db, job_url=payload.jobUrl)


@router.patch("/jobs/{job_id}")
async def update_job_endpoint(
    job_id: str,
    payload: JobStatusUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Update job status, notes, cover note, or follow-up reminder."""
    row = await update_job_status(
        db,
        job_id=job_id,
        status=payload.status,
        notes=payload.notes,
        follow_up_days=payload.followUpDays,
        cover_note=payload.coverNote,
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Job application not found")
    return serialize_job_application(row)
