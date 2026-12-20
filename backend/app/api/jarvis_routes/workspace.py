"""Jarvis workspace."""

from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.jarvis_routes.shared import _get_redis
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    GmailTriageItem,
    GoogleOAuthCredential,
)
from app.db.session import get_db_session
from app.services.gmail_monitor import serialize_triage_item, sync_and_triage_gmail

router = APIRouter()


@router.get("/workspace/check")
async def check_workspace(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return unread Gmail triage items requiring attention & connection status."""
    cred = (
        await db.execute(
            select(GoogleOAuthCredential).order_by(desc(GoogleOAuthCredential.updatedAt)).limit(1)
        )
    ).scalar_one_or_none()
    rows = (
        (
            await db.execute(
                select(GmailTriageItem)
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
            "calendar": any("calendar" in s for s in scopes),
            "tasks": any("tasks" in s for s in scopes),
        },
        "items": [serialize_triage_item(r) for r in rows],
    }


@router.post("/gmail/sync")
async def trigger_gmail_sync(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Trigger immediate Gmail inbox sync & AI urgency triage."""
    return await sync_and_triage_gmail(db, _get_redis(request), max_messages=15)


@router.post("/gmail/items/{item_id}/dismiss")
async def dismiss_gmail_item(
    item_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    row = (
        await db.execute(select(GmailTriageItem).where(GmailTriageItem.id == item_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Gmail triage item not found")
    row.status = "resolved"
    await db.commit()
    return {"success": True}
