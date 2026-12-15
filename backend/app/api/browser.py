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

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    BrowserSiteConfig,
    SessionVaultEntry,
    SiteConnection,
)
from app.db.session import get_db_session

router = APIRouter(prefix="/api/browser", tags=["browser"])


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
