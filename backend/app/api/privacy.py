"""
File: privacy.py
Description: Tenant privacy, support grants, consent, and access log API (JARVIS v13 Phase 4).

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_tenant
from app.core.security import AdminSessionPayload
from app.db.session import get_db_session
from app.services.trust_ops import (
    MAX_GRANT_HOURS,
    MIN_GRANT_HOURS,
    VALID_GRANT_SCOPES,
    create_support_grant,
    get_active_grant,
    get_user_consent,
    list_tenant_access_log,
    revoke_support_grant,
    upsert_user_consent,
)

router = APIRouter(tags=["privacy"])


class GrantCreateBody(BaseModel):
    """Request body for creating a support diagnostics grant."""

    scope: str = Field(default="diagnostics")
    hours: int = Field(default=4, ge=MIN_GRANT_HOURS, le=MAX_GRANT_HOURS)


class ConsentUpdateBody(BaseModel):
    """Patch body for marketing / policy consent."""

    product_updates: bool | None = None
    marketing: bool | None = None
    tos_version: str | None = Field(default=None, max_length=32)
    privacy_version: str | None = Field(default=None, max_length=32)


@router.post("/api/app/privacy/grants")
async def create_grant(
    body: GrantCreateBody,
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Allow founder support diagnostics for a bounded duration."""
    if body.scope not in VALID_GRANT_SCOPES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid scope")
    try:
        grant = await create_support_grant(
            db,
            tenant_id=tenant.tenant_id,
            scope=body.scope,
            hours=body.hours,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await db.commit()
    return {
        "id": grant.id,
        "scope": grant.scope,
        "expiresAt": grant.expiresAt.isoformat(),
        "createdAt": grant.createdAt.isoformat(),
    }


@router.get("/api/app/privacy/grants/active")
async def get_active_grant_route(
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return the active support grant for the tenant, if any."""
    grant = await get_active_grant(db, tenant.tenant_id)
    if grant is None:
        return {"active": False}
    return {
        "active": True,
        "id": grant.id,
        "scope": grant.scope,
        "expiresAt": grant.expiresAt.isoformat(),
        "createdAt": grant.createdAt.isoformat(),
    }


@router.delete("/api/app/privacy/grants/active")
async def revoke_active_grant(
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Instantly revoke the active support grant."""
    ok = await revoke_support_grant(db, tenant_id=tenant.tenant_id)
    await db.commit()
    return {"revoked": ok}


@router.get("/api/app/privacy/access-log")
async def access_log(
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """List tenant-visible owner/support access events."""
    rows = await list_tenant_access_log(db, tenant.tenant_id)
    return {
        "entries": [
            {
                "id": r.id,
                "actor": r.actor,
                "action": r.action,
                "grantId": r.grantId,
                "createdAt": r.createdAt.isoformat(),
            }
            for r in rows
        ]
    }


@router.get("/api/app/privacy/consent")
async def read_consent(
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return stored consent / policy versions."""
    row = await get_user_consent(db, tenant.tenant_id)
    if row is None:
        return {"consent": None}
    return {
        "consent": {
            "productUpdates": row.productUpdates,
            "marketing": row.marketing,
            "tosVersion": row.tosVersion,
            "privacyVersion": row.privacyVersion,
            "acceptedAt": row.acceptedAt.isoformat(),
            "updatedAt": row.updatedAt.isoformat(),
        }
    }


@router.put("/api/app/privacy/consent")
async def update_consent(
    body: ConsentUpdateBody,
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Upsert marketing and policy consent."""
    row = await upsert_user_consent(
        db,
        tenant_id=tenant.tenant_id,
        product_updates=body.product_updates,
        marketing=body.marketing,
        tos_version=body.tos_version,
        privacy_version=body.privacy_version,
    )
    await db.commit()
    return {
        "productUpdates": row.productUpdates,
        "marketing": row.marketing,
        "tosVersion": row.tosVersion,
        "privacyVersion": row.privacyVersion,
        "updatedAt": row.updatedAt.isoformat(),
    }
