"""JARVIS workspace."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime
from sqlalchemy import desc

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis
from app.db.models.jarvis import (
    GmailTriageItem,
)
from app.services import workspace_actions
from app.services.gmail_monitor import (
    credential_query,
    inbox_query,
    serialize_triage_item,
    sync_and_triage_gmail,
)

router = APIRouter()


@router.get("/workspace/check")
async def check_workspace(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Probe granted access without returning mailbox, calendar or task contents."""
    import httpx

    from app.services.gmail_monitor import get_valid_google_access_token

    try:
        token, _cred = await get_valid_google_access_token(db)
    except (httpx.HTTPError, ValueError):
        raise HTTPException(
            502, "Google token refresh failed. Check your OAuth client and reconnect."
        ) from None
    if not token:
        raise HTTPException(409, "Reconnect Google Workspace in Settings to refresh access.")
    endpoints = {
        "Gmail": "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress",
        "Calendar": "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1&fields=kind",
        "Tasks": "https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1&fields=kind",
    }
    async with httpx.AsyncClient(timeout=8) as client:

        async def probe(url: str) -> str:
            try:
                response = await client.get(url, headers={"Authorization": f"Bearer {token}"})
                return "OK" if response.is_success else f"HTTP {response.status_code}"
            except httpx.HTTPError:
                return "Unavailable"

        values = await asyncio.gather(*(probe(url) for url in endpoints.values()))
    return {"checks": dict(zip(endpoints, values, strict=True))}


@router.get("/gmail/attention")
async def get_gmail_attention(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return unread Gmail triage items requiring attention & connection status."""
    cred = (await db.execute(credential_query())).scalar_one_or_none()
    rows = (
        (
            await db.execute(
                inbox_query()
                .where(
                    GmailTriageItem.requiresAttention.is_(True),
                    GmailTriageItem.status == "unread",
                )
                .order_by(desc(GmailTriageItem.receivedAt))
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    scopes = list(cred.scopes or []) if cred else []
    return {
        "connected": cred is not None and any("gmail" in s for s in scopes),
        "email": cred.email if cred else None,
        "lastSyncAt": cred.lastGmailSyncAt.isoformat() if cred and cred.lastGmailSyncAt else None,
        "scopes": scopes,
        "services": {
            "profile": any(s in ("openid", "email", "profile") or "userinfo" in s for s in scopes),
            "gmailRead": any("gmail.readonly" in s or "mail.google.com" in s for s in scopes),
            "gmailCompose": any(
                "gmail.compose" in s or "gmail.send" in s or "mail.google.com" in s for s in scopes
            ),
            "calendarWrite": any(
                s.endswith(("/auth/calendar", "/auth/calendar.events")) for s in scopes
            ),
            "driveFile": any(s.endswith("/auth/drive.file") for s in scopes),
            "sheets": any(s.endswith(("/auth/drive.file", "/auth/spreadsheets")) for s in scopes),
            "calendar": any("calendar" in s for s in scopes),
            "tasks": any("tasks" in s for s in scopes),
        },
        "items": [serialize_triage_item(r) for r in rows],
    }


@router.post("/gmail/sync")
async def trigger_gmail_sync(
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Trigger immediate Gmail inbox sync & AI urgency triage."""
    return await sync_and_triage_gmail(db, get_redis(request), max_messages=15)


@router.post("/gmail/items/{item_id}/dismiss")
async def dismiss_gmail_item(
    item_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    row = (
        await db.execute(inbox_query().where(GmailTriageItem.id == item_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Gmail triage item not found")
    row.status = "resolved"
    await db.commit()
    return {"success": True}


@router.get("/calendar/events")
async def events(_: SignedInAdmin, db: DatabaseSession, start: AwareDatetime, end: AwareDatetime):
    return await workspace_actions.google_read(db, "calendar", start, end)


@router.get("/drive/files")
async def files(_: SignedInAdmin, db: DatabaseSession):
    return await workspace_actions.google_read(db, "files")


@router.post("/workspace/propose")
async def propose_change(_: SignedInAdmin, db: DatabaseSession, payload: workspace_actions.Change):
    return await workspace_actions.propose(db, payload)


@router.get("/drive/files/{sid}")
async def preview_file(sid: str, _: SignedInAdmin, db: DatabaseSession):
    return await workspace_actions.file_preview(db, sid)


@router.post("/drive/files/{sid}/edits")
async def propose_edit(
    sid: str, edit: workspace_actions.SheetEdit, _: SignedInAdmin, db: DatabaseSession
):
    return await workspace_actions.propose_sheet_edit(db, sid, edit)
