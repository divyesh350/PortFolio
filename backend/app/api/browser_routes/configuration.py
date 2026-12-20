"""Browser configuration."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSiteConfig,
)
from app.db.session import get_db_session

router = APIRouter()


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
