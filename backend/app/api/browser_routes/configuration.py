"""Browser configuration."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import owned, resolve_account_scope
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSiteConfig,
)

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
    _: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(BrowserSiteConfig)
                .where(*owned(BrowserSiteConfig, scope))
                .order_by(BrowserSiteConfig.site.asc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_site_config(r) for r in rows]


@router.post("/sites")
async def upsert_site_config(
    payload: SiteConfigCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    config = (
        await db.execute(
            select(BrowserSiteConfig).where(
                BrowserSiteConfig.site == payload.site,
                *owned(BrowserSiteConfig, scope),
            )
        )
    ).scalar_one_or_none()
    if config:
        for field, val in payload.model_dump(exclude_unset=True).items():
            setattr(config, field, val)
    else:
        data = payload.model_dump()
        config = BrowserSiteConfig(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            **data,
        )
        db.add(config)
    await db.commit()
    await db.refresh(config)
    return serialize_site_config(config)


@router.patch("/sites/{site}")
async def update_site_config(
    site: str,
    payload: SiteConfigUpdate,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope(admin)
    config = (
        await db.execute(
            select(BrowserSiteConfig).where(
                BrowserSiteConfig.site == site, *owned(BrowserSiteConfig, scope)
            )
        )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope(admin)
    config = (
        await db.execute(
            select(BrowserSiteConfig).where(
                BrowserSiteConfig.site == site, *owned(BrowserSiteConfig, scope)
            )
        )
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Site config not found")
    await db.delete(config)
    await db.commit()
    return {"success": True}


@router.get("/providers")
async def list_provider_configs(
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope(admin)
    rows = (
        (
            await db.execute(
                select(BrowserProviderConfig)
                .where(*owned(BrowserProviderConfig, scope))
                .order_by(BrowserProviderConfig.priority.asc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_provider_config(r) for r in rows]


@router.post("/providers")
async def upsert_provider_config(
    payload: ProviderConfigCreate,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    from app.core.utils import owned, resolve_account_scope, stamp_scope

    scope = resolve_account_scope(admin)
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(
                BrowserProviderConfig.provider == payload.provider,
                *owned(BrowserProviderConfig, scope),
            )
        )
    ).scalar_one_or_none()
    if config:
        for field, val in payload.model_dump(exclude_unset=True).items():
            setattr(config, field, val)
    else:
        config = BrowserProviderConfig(**payload.model_dump())
        stamp_scope(config, scope)
        db.add(config)
    await db.commit()
    await db.refresh(config)
    return serialize_provider_config(config)


@router.patch("/providers/{provider}")
async def update_provider_config(
    provider: str,
    payload: ProviderConfigUpdate,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope(admin)
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(
                BrowserProviderConfig.provider == provider,
                *owned(BrowserProviderConfig, scope),
            )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope(admin)
    config = (
        await db.execute(
            select(BrowserProviderConfig).where(
                BrowserProviderConfig.provider == provider,
                *owned(BrowserProviderConfig, scope),
            )
        )
    ).scalar_one_or_none()
    if not config:
        raise HTTPException(status_code=404, detail="Provider config not found")
    await db.delete(config)
    await db.commit()
    return {"success": True}
