"""
File: google_workspace.py
Description: FastAPI endpoints for Google Workspace OAuth2 (`/api/admin/settings/google*`),
             MCP tool diagnostics, and on-demand two-way Google Tasks sync
             (`/api/admin/life-os/tasks/sync`).

Responsibilities:
    - Serve `GET/POST/DELETE /api/admin/settings/google` matching the v10/v11 Settings UI.
    - Serve CSRF-protected `GET /api/admin/settings/google/connect` and `/callback`.
    - Serve `GET/POST /api/admin/life-os/tasks/sync` for `/admin/workspace` manual sync.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import os
import time
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis
from app.db.session import get_db_session
from app.google_workspace.auth import (
    GoogleAuthError,
    build_google_consent_url,
    clear_google_workspace_credentials,
    create_google_oauth_state,
    exchange_google_code_for_tokens,
    get_google_workspace_status,
    google_authorized_fetch,
    google_consent_scopes,
    resolve_google_oauth_credentials,
    save_google_client_credentials,
    verify_google_oauth_state,
)
from app.google_workspace.tasks_sync import (
    get_google_tasks_sync_status,
    sync_google_tasks_two_way,
)

router = APIRouter(tags=["google-workspace"])


def _resolve_origin(request: Request) -> str:
    configured = (os.getenv("NEXT_PUBLIC_APP_URL") or "").strip()
    if configured:
        return configured.rstrip("/")
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "http"
    host = (
        request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    )
    return f"{proto}://{host}".rstrip("/")


class GooglePostPayload(BaseModel):
    action: str
    google_client_id: str | None = None
    google_client_secret: str | None = None


@router.get("/api/admin/settings/google")
async def get_google_settings_status(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    status = await get_google_workspace_status(db)
    return {"status": status}


@router.post("/api/admin/settings/google")
async def mutate_google_settings(
    payload: GooglePostPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    if payload.action == "save_credentials":
        status = await save_google_client_credentials(
            db,
            client_id=payload.google_client_id,
            client_secret=payload.google_client_secret,
        )
        return JSONResponse(content={"success": True, "status": status})

    if payload.action != "test":
        raise HTTPException(status_code=400, detail="Unsupported Google Workspace action.")

    t0 = time.perf_counter()
    redis_client = get_redis(request)
    try:
        cal_res = await google_authorized_fetch(
            db,
            redis_client,
            "GET",
            "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=3",
        )
        if cal_res.status_code >= 400:
            return JSONResponse(
                status_code=400,
                content={
                    "ok": False,
                    "error": f"Google Calendar probe failed (HTTP {cal_res.status_code}).",
                },
            )
        tasks_res = await google_authorized_fetch(
            db,
            redis_client,
            "GET",
            "https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=3",
        )
        status = await get_google_workspace_status(db)
        return JSONResponse(
            content={
                "ok": True,
                "connectedEmail": status.get("connectedEmail"),
                "tasksReachable": tasks_res.status_code < 400,
                "latencyMs": round((time.perf_counter() - t0) * 1000),
                "status": status,
            }
        )
    except GoogleAuthError as exc:
        return JSONResponse(status_code=400, content={"ok": False, "error": str(exc)})


@router.delete("/api/admin/settings/google")
async def delete_google_settings(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    body = await request.json() if await request.body() else {}
    scope = "all" if isinstance(body, dict) and body.get("scope") == "all" else "connection"
    status = await clear_google_workspace_credentials(db, get_redis(request), scope=scope)
    return {"success": True, "status": status}


@router.get("/api/admin/settings/google/connect")
async def start_google_oauth_connect(
    request: Request,
    session: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    includePlaces: str | None = Query(default=None),
    mode: str | None = Query(default=None),
) -> Any:
    origin = _resolve_origin(request)
    creds = await resolve_google_oauth_credentials(db)
    if creds is None:
        return RedirectResponse(
            url=f"{origin}/admin/settings?tab=integrations&google=missing_credentials",
            status_code=302,
        )

    redirect_uri = f"{origin}/api/admin/settings/google/callback"
    state = create_google_oauth_state(session.sub)
    scopes = google_consent_scopes(include_places=(includePlaces == "1"))
    consent_url = build_google_consent_url(
        client_id=creds.client_id,
        redirect_uri=redirect_uri,
        state=state,
        scopes=scopes,
    )
    if mode == "json":
        return {"ok": True, "authUrl": consent_url, "redirectUri": redirect_uri}
    return RedirectResponse(url=consent_url, status_code=302)


@router.get("/api/admin/settings/google/callback")
async def handle_google_oauth_callback(
    request: Request,
    session: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
) -> RedirectResponse:
    origin = _resolve_origin(request)
    base_url = f"{origin}/admin/settings?tab=integrations"

    if error:
        return RedirectResponse(
            url=f"{base_url}&google=error&reason={quote(error)}", status_code=302
        )
    if not code or not state:
        return RedirectResponse(url=f"{base_url}&google=missing_code", status_code=302)

    verified = verify_google_oauth_state(state)
    if not verified or verified["sub"] != session.sub:
        return RedirectResponse(url=f"{base_url}&google=invalid_state", status_code=302)

    try:
        await exchange_google_code_for_tokens(
            db,
            get_redis(request),
            code=code.strip(),
            redirect_uri=f"{origin}/api/admin/settings/google/callback",
        )
        return RedirectResponse(url=f"{base_url}&google=connected", status_code=302)
    except GoogleAuthError as exc:
        return RedirectResponse(
            url=f"{base_url}&google=error&reason={quote(str(exc)[:120])}",
            status_code=302,
        )


@router.get("/api/admin/life-os/tasks/sync")
async def get_tasks_sync_status_route(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await get_google_tasks_sync_status(db, get_redis(request))


@router.post("/api/admin/life-os/tasks/sync")
async def run_tasks_sync_now_route(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    fullResync: bool = Query(default=False),
) -> dict[str, Any]:
    return await sync_google_tasks_two_way(db, get_redis(request), full_resync=fullResync)


@router.get("/api/admin/google/drive/resumes")
async def list_google_drive_resumes(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    q: str | None = Query(default=None, max_length=120),
) -> dict[str, Any]:
    """List PDF and Google Doc files from the connected Google Drive."""
    clauses = [
        "trashed = false",
        "(mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.document')",
    ]
    if q and q.strip():
        escaped = q.strip().replace("\\", "\\\\").replace("'", "\\'")
        clauses.append(f"name contains '{escaped}'")
    drive_q = quote(" and ".join(clauses), safe="")
    fields = quote("files(id,name,mimeType,size,modifiedTime,webViewLink)", safe="")
    url = (
        "https://www.googleapis.com/drive/v3/files"
        f"?q={drive_q}&orderBy=modifiedTime%20desc&pageSize=20&fields={fields}"
    )

    try:
        res = await google_authorized_fetch(db, get_redis(request), "GET", url)
    except GoogleAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not res.is_success:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to list Google Drive files (HTTP {res.status_code}).",
        )

    raw_files = res.json().get("files") or []
    files = [
        {
            "id": f.get("id"),
            "name": f.get("name") or "Untitled",
            "mimeType": f.get("mimeType") or "",
            "size": int(f["size"]) if str(f.get("size") or "").isdigit() else None,
            "modifiedTime": f.get("modifiedTime"),
            "webViewLink": f.get("webViewLink"),
        }
        for f in raw_files
        if isinstance(f, dict) and f.get("id")
    ]
    return {"files": files}
