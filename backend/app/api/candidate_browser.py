"""
File: candidate_browser.py
Description: Milestone M6 FastAPI routes & WebSocket relay for CandidateApplyProfile Q&A,
             Hybrid Local Indian-IP Browser sessions, and Live CDP Screencast Viewer (`/ws/browser/{id}`).

Responsibilities:
    - Serve `/api/admin/preferences/apply-profile` (`GET`/`PUT`/`PATCH`), `/interview` (`POST`),
      and `/hydrate` (`POST`).
    - Serve `/api/jarvis/browser/sessions` (`GET`/`POST`), `/sessions/{id}` (`GET`/`POST`),
      `/sessions/{id}/screenshot` (`GET`), and `/api/admin/browser/usage` (`GET`).
    - Serve authenticated bidirectional WebSocket `/ws/browser/{session_id}` streaming JPEG frames
      and forwarding pause/resume/takeover/input/approve_submit/save_to_obsidian/kill commands.

Dependencies:
    - fastapi
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import base64
import json
from datetime import datetime
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.provider_router import (
    BrowserPreflightError,
    BrowserRouterError,
    list_v11_provider_statuses,
    preflight_browser_launch,
)
from app.browser.session_manager import (
    browser_frames_channel,
    browser_latest_frame_key,
    create_browser_session,
    send_session_command,
    serialize_browser_session,
)
from app.core.auth import require_admin
from app.core.security import SESSION_COOKIE_NAME, AdminSessionPayload, verify_session_token
from app.core.utils import get_jarvis_settings, get_redis, redis_get_str
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import BrowserSession
from app.db.session import get_db_session
from app.services.b2_storage import get_b2_bytes, resolve_b2_settings
from app.services.candidate_profile import (
    apply_interview_answers,
    get_or_create_candidate_profile,
    hydrate_candidate_profile_from_resume,
    serialize_candidate_profile,
    update_candidate_profile,
)
from app.services.state_snapshot import IST, get_ist_now

router = APIRouter(tags=["candidate-browser"])


# ---------------------------------------------------------------------------
# Candidate Apply Profile & "Complete with JARVIS" Q&A
# ---------------------------------------------------------------------------


@router.get("/api/admin/preferences/apply-profile")
async def get_apply_profile(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    profile = await get_or_create_candidate_profile(db)
    return {"profile": serialize_candidate_profile(profile)}


@router.put("/api/admin/preferences/apply-profile")
@router.patch("/api/admin/preferences/apply-profile")
async def save_apply_profile(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    profile = await update_candidate_profile(db, body, get_redis(request))
    return {"success": True, "profile": profile}


class InterviewAnswersPayload(BaseModel):
    answers: dict[str, Any] = Field(default_factory=dict)


@router.post("/api/admin/preferences/apply-profile/interview")
async def submit_apply_profile_interview(
    payload: InterviewAnswersPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    res = await apply_interview_answers(db, payload.answers, get_redis(request))
    return {"success": True, **res}


@router.post("/api/admin/preferences/apply-profile/hydrate")
async def hydrate_apply_profile(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    active_resume = (
        await db.execute(
            select(ResumeDocument)
            .where(ResumeDocument.isActive.is_(True))
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if active_resume is None or not isinstance(active_resume.parsedJson, dict):
        profile = await get_or_create_candidate_profile(db)
        return {
            "success": True,
            "hydratedFromResume": False,
            "profile": serialize_candidate_profile(profile),
        }
    hydrated = await hydrate_candidate_profile_from_resume(
        db, active_resume.parsedJson, get_redis(request)
    )
    return {"success": True, "hydratedFromResume": True, "profile": hydrated}


# ---------------------------------------------------------------------------
# Hybrid Browser Sessions & Live Usage Telemetry
# ---------------------------------------------------------------------------


@router.get("/api/admin/browser/usage")
async def get_v11_browser_usage(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    now_ist = get_ist_now()
    month = now_ist.strftime("%Y-%m")
    month_start = datetime(now_ist.year, now_ist.month, 1, tzinfo=IST)

    rows = (
        (await db.execute(select(BrowserSession).where(BrowserSession.startedAt >= month_start)))
        .scalars()
        .all()
    )
    settings = await get_jarvis_settings(db)

    submitted = sum(1 for r in rows if r.status == "submitted")
    units = sum(int(r.unitsEstimate or 0) for r in rows)
    by_site: dict[str, dict[str, Any]] = {}
    for r in rows:
        bucket = by_site.setdefault(r.site, {"site": r.site, "sessions": 0, "submitted": 0})
        bucket["sessions"] += 1
        if r.status == "submitted":
            bucket["submitted"] += 1

    completed_count = sum(1 for r in rows if r.status in ("submitted", "completed", "failed"))
    success_rate = round(submitted / completed_count, 2) if completed_count > 0 else None
    providers = await list_v11_provider_statuses(db, get_redis(request))

    return {
        "month": month,
        "sessions": len(rows),
        "submitted": submitted,
        "units": units,
        "monthlyUnitCap": int(settings.browserMonthlyUnitCap or 15000) if settings else 15000,
        "killSwitch": bool(settings.browserKillSwitch) if settings else False,
        "bySite": list(by_site.values()),
        "successRate": success_rate,
        "providers": providers,
    }


@router.get("/api/jarvis/browser/sessions")
async def list_v11_browser_sessions(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    active: str | None = Query(default=None),
) -> dict[str, Any]:
    stmt = select(BrowserSession).order_by(BrowserSession.startedAt.desc()).limit(40)
    if active == "1":
        stmt = (
            select(BrowserSession)
            .where(
                BrowserSession.status.in_(
                    ["queued", "pending", "running", "paused", "takeover", "review"]
                )
            )
            .order_by(BrowserSession.startedAt.desc())
            .limit(20)
        )
    rows = (await db.execute(stmt)).scalars().all()
    return {"sessions": [serialize_browser_session(s) for s in rows]}


class StartBrowserSessionPayload(BaseModel):
    url: str = Field(min_length=4, max_length=2000)
    site: str | None = None
    mode: str = "web_action"
    sessionKind: str | None = "general"
    goalPrompt: str = ""
    jobApplicationId: str | None = None
    requestedProvider: str | None = None


@router.post("/api/jarvis/browser/sessions", status_code=201)
async def start_v11_browser_session(
    payload: StartBrowserSessionPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    redis_client = get_redis(request)
    try:
        await preflight_browser_launch(
            db,
            redis_client,
            url=payload.url,
            site=payload.site,
            requested_provider=payload.requestedProvider,
        )
        created = await create_browser_session(
            db,
            redis_client,
            url=payload.url,
            site=payload.site,
            mode=payload.mode,
            session_kind=payload.sessionKind,
            goal_prompt=payload.goalPrompt,
            job_application_id=payload.jobApplicationId,
            requested_provider=payload.requestedProvider,
        )
        return JSONResponse(status_code=201, content=created)
    except BrowserPreflightError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": exc.explanation, "errorDiagnostic": exc.to_diagnostic()},
        )
    except PermissionError as exc:
        return JSONResponse(
            status_code=402,
            content={
                "error": str(exc),
                "code": "UPGRADE_REQUIRED",
                "upgradeCta": "/admin/settings#billing",
                "errorDiagnostic": {
                    "code": "UPGRADE_REQUIRED",
                    "title": "Upgrade required for Docker Browser",
                    "explanation": str(exc),
                    "remediationAction": {
                        "label": "Upgrade to Pro",
                        "type": "navigate",
                        "routeOrPayload": "/admin/settings#billing",
                    },
                },
            },
        )
    except (ValueError, BrowserRouterError) as exc:
        return JSONResponse(
            status_code=400,
            content={
                "error": str(exc),
                "errorDiagnostic": {
                    "code": "BROWSER_LAUNCH_REJECTED",
                    "title": "Unable to Start Browser Session",
                    "explanation": str(exc),
                },
            },
        )


@router.get("/api/jarvis/browser/sessions/{session_id}")
async def get_v11_browser_session(
    session_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    s = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if s is None:
        raise HTTPException(status_code=404, detail="BrowserSession not found")
    return {"session": serialize_browser_session(s)}


@router.post("/api/jarvis/browser/sessions/{session_id}")
async def control_v11_browser_session(
    session_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    action = str(body.get("action") or "").strip()
    if not action:
        raise HTTPException(status_code=400, detail="action is required")
    try:
        return await send_session_command(
            db,
            get_redis(request),
            session_id,
            action,
            input_event=body.get("input") if isinstance(body.get("input"), dict) else None,
            summary=body.get("summary") if isinstance(body.get("summary"), str) else None,
        )
    except ValueError as exc:
        status_code = 409 if "Submit stays locked" in str(exc) else 400
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc


@router.get("/api/jarvis/browser/sessions/{session_id}/screenshot")
async def get_browser_session_screenshot(
    session_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    redis_client = get_redis(request)
    cached = await redis_get_str(redis_client, browser_latest_frame_key(session_id))
    if cached:
        try:
            img = base64.b64decode(cached)
            return Response(
                content=img,
                media_type="image/jpeg",
                headers={"Cache-Control": "private, no-store"},
            )
        except ValueError:
            pass

    s = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    key = (s.proofKey or s.lastScreenshotKey) if s else None
    if not key:
        raise HTTPException(status_code=404, detail="No screenshot stored.")
    cfg = await resolve_b2_settings(db)
    if cfg is None:
        raise HTTPException(status_code=404, detail="B2 storage not configured.")
    try:
        raw = await get_b2_bytes(cfg, key)
    except (OSError, RuntimeError) as exc:
        raise HTTPException(status_code=404, detail="Screenshot could not be loaded.") from exc
    return Response(
        content=raw,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store"},
    )


# ---------------------------------------------------------------------------
# Authenticated Live CDP Screencast WebSocket (/ws/browser/{session_id})
# ---------------------------------------------------------------------------


@router.websocket("/ws/browser/{session_id}")
async def browser_screencast_ws(
    websocket: WebSocket,
    session_id: str,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> None:
    token = websocket.cookies.get(SESSION_COOKIE_NAME) or ""
    if not token:
        auth_hdr = websocket.headers.get("authorization") or ""
        if auth_hdr.startswith("Bearer "):
            token = auth_hdr[7:].strip()
    admin = verify_session_token(token) if token else None
    if admin is None:
        await websocket.close(code=4001)
        return

    from app.core.utils import set_current_tenant_id

    set_current_tenant_id(admin.tenant_id)
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None or session_row.tenantId != admin.tenant_id:
        await websocket.close(code=4403)
        return

    await websocket.accept()
    redis_client = getattr(websocket.app.state, "redis", None)
    await websocket.send_json({"type": "status", "session": serialize_browser_session(session_row)})

    cached_frame = await redis_get_str(redis_client, browser_latest_frame_key(session_id))
    if cached_frame:
        await websocket.send_json(
            {"type": "frame", "sessionId": session_id, "imageBase64": cached_frame}
        )

    async def _forward_pubsub() -> None:
        if redis_client is None or not hasattr(redis_client, "pubsub"):
            await asyncio.Event().wait()
            return
        pubsub = redis_client.pubsub()
        await pubsub.subscribe(browser_frames_channel(session_id))
        try:
            async for msg in pubsub.listen():
                if msg.get("type") != "message":
                    continue
                raw_data = msg.get("data")
                if isinstance(raw_data, bytes):
                    raw_data = raw_data.decode("utf-8", errors="ignore")
                if isinstance(raw_data, str):
                    await websocket.send_text(raw_data)
        except (RedisError, WebSocketDisconnect, asyncio.CancelledError, OSError):
            pass
        finally:
            await pubsub.unsubscribe(browser_frames_channel(session_id))

    async def _receive_commands() -> None:
        try:
            while True:
                raw_text = await websocket.receive_text()
                try:
                    cmd = json.loads(raw_text)
                except json.JSONDecodeError:
                    continue
                if not isinstance(cmd, dict):
                    continue
                action = str(cmd.get("action") or "").strip()
                if not action:
                    continue
                try:
                    res = await send_session_command(
                        db,
                        redis_client,
                        session_id,
                        action,
                        input_event=cmd.get("input")
                        if isinstance(cmd.get("input"), dict)
                        else None,
                    )
                    await websocket.send_json(
                        {"type": "ack", "action": action, "ok": res.get("ok")}
                    )
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "error": str(exc)})
        except WebSocketDisconnect:
            pass

    pub_task = asyncio.create_task(_forward_pubsub())
    recv_task = asyncio.create_task(_receive_commands())
    try:
        done, pending = await asyncio.wait(
            {pub_task, recv_task}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
        for task in done:
            _ = task.exception() if not task.cancelled() else None
    finally:
        for task in (pub_task, recv_task):
            if not task.done():
                task.cancel()
