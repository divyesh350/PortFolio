"""Browser sessions."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    BrowserSession,
)
from app.db.session import get_db_session

router = APIRouter()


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
