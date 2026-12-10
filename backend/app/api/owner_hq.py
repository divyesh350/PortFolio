"""
File: owner_hq.py
Description: Owner HQ API endpoints (`/api/owner/*`) mounted exclusively on `owner_api` (:8001).

Responsibilities:
    - Overview metrics, telemetry-only Tenant Inspector, passkey-gated tenant actions.
    - Instant FeatureFlag kill switches (DB + Redis).
    - Hash-chained OwnerAuditLog viewer & verifier.
    - Envelope-encrypted PlatformSecret management (never returns plaintext).

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import TERMINAL_SESSION_STATUSES, send_session_command
from app.core.auth import get_trusted_client_ip, require_owner, require_owner_stepup
from app.core.security import OwnerSessionPayload
from app.core.utils import set_current_tenant_id
from app.db.models.base import new_id
from app.db.models.billing_v13 import Plan, PlanVersion, Subscription
from app.db.models.jarvis import BrowserSession
from app.db.models.platform import (
    FeatureFlag,
    OwnerAuditLog,
    PlatformSecret,
    TenantCost,
    TenantHealth,
    TenantUsageDaily,
)
from app.db.models.tenant import Tenant
from app.db.session import get_db_session
from app.services.plans_ledger import create_plan_version
from app.services.platform_ops import (
    append_owner_audit_log,
    encrypt_platform_secret,
    verify_audit_chain_rows,
)
from app.services.trust_ops import (
    append_tenant_access_log,
    build_support_view,
    get_active_grant,
)

router = APIRouter(prefix="/api/owner", tags=["owner-hq"])


class FlagToggleBody(BaseModel):
    """Payload for toggling a platform FeatureFlag."""

    enabled: bool
    tenant_override_json: dict[str, Any] | None = None


class PlanOverrideBody(BaseModel):
    """Payload for overriding a tenant's plan or limits."""

    plan_override: str | None = Field(default=None, max_length=32)
    browser_minutes_cap: int | None = Field(default=None, ge=0, le=100000)


class PlatformSecretBody(BaseModel):
    """Payload for storing an envelope-encrypted PlatformSecret."""

    value: str = Field(min_length=1, max_length=4096)


class PlanVersionBody(BaseModel):
    """Payload for publishing a new immutable PlanVersion in HQ."""

    price_inr_paise: int = Field(ge=0)
    price_usd_cents: int = Field(ge=0)
    limits_json: dict[str, Any] = Field(default_factory=dict)
    gateway_plan_ids_json: dict[str, Any] = Field(default_factory=dict)


@router.get("/overview")
async def owner_overview(
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return platform-level overview metrics without touching tenant content tables."""
    total_tenants = (await db.execute(select(func.count(Tenant.id)))).scalar_one()
    active_tenants = (
        await db.execute(select(func.count(Tenant.id)).where(Tenant.status == "active"))
    ).scalar_one()
    flags = (await db.execute(select(FeatureFlag))).scalars().all()
    return {
        "owner": owner.email,
        "totalTenants": total_tenants,
        "activeTenants": active_tenants,
        "flags": {f.key: f.enabled for f in flags},
    }


@router.get("/tenants")
async def list_tenants(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status_filter: str | None = None,
) -> dict[str, Any]:
    """List tenants with status/tier metadata (telemetry only)."""
    stmt = select(Tenant).order_by(Tenant.createdAt.desc())
    if status_filter:
        stmt = stmt.where(Tenant.status == status_filter)
    rows = (await db.execute(stmt)).scalars().all()
    return {
        "tenants": [
            {
                "id": t.id,
                "slug": t.slug,
                "status": t.status,
                "planTier": t.planTier,
                "planOverride": t.planOverride,
                "billingStatus": t.billingStatus,
                "onboardingStage": t.onboardingStage,
                "browserMinutesUsed": t.browserMinutesUsed,
                "browserMinutesCap": t.browserMinutesCap,
                "region": t.region,
                "createdAt": t.createdAt.isoformat(),
            }
            for t in rows
        ]
    }


@router.get("/tenants/{tenant_id}")
async def inspect_tenant(
    tenant_id: str,
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Inspect a single tenant's content-free telemetry (Health, UsageDaily, Cost)."""
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    health = (
        await db.execute(select(TenantHealth).where(TenantHealth.tenantId == tenant_id))
    ).scalar_one_or_none()
    usage = (
        (
            await db.execute(
                select(TenantUsageDaily)
                .where(TenantUsageDaily.tenantId == tenant_id)
                .order_by(TenantUsageDaily.day.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )
    costs = (
        (
            await db.execute(
                select(TenantCost)
                .where(TenantCost.tenantId == tenant_id)
                .order_by(TenantCost.day.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )

    return {
        "tenant": {
            "id": tenant.id,
            "slug": tenant.slug,
            "status": tenant.status,
            "planTier": tenant.planTier,
            "planOverride": tenant.planOverride,
            "billingStatus": tenant.billingStatus,
            "browserMinutesUsed": tenant.browserMinutesUsed,
            "browserMinutesCap": tenant.browserMinutesCap,
        },
        "health": (
            {
                "googleLinked": health.googleLinked,
                "telegramLinked": health.telegramLinked,
                "pgRowsCount": health.pgRowsCount,
                "vectorChunks": health.vectorChunks,
                "b2Bytes": health.b2Bytes,
                "lastErrorCode": health.lastErrorCode,
            }
            if health
            else None
        ),
        "usageDaily": [
            {
                "day": u.day.isoformat(),
                "byokCalls": u.byokCalls,
                "managedCalls": u.managedCalls,
                "tokensIn": u.tokensIn,
                "tokensOut": u.tokensOut,
                "browserMinutes": u.browserMinutes,
                "errorCount": u.errorCount,
            }
            for u in usage
        ],
        "costDaily": [
            {
                "day": c.day.isoformat(),
                "managedUsdCents": c.managedUsdCents,
                "browserUsdCents": c.browserUsdCents,
                "storageUsdCents": c.storageUsdCents,
            }
            for c in costs
        ],
    }


@router.post("/tenants/{tenant_id}/suspend")
async def suspend_tenant(
    tenant_id: str,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Suspend a tenant workspace (requires WebAuthn step-up and writes OwnerAuditLog)."""
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    tenant.status = "suspended"
    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="tenant.suspend",
        target=tenant_id,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
    )
    await db.commit()
    return {"ok": True, "tenantId": tenant_id, "status": tenant.status}


@router.post("/tenants/{tenant_id}/unsuspend")
async def unsuspend_tenant(
    tenant_id: str,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Restore a suspended tenant workspace (requires WebAuthn step-up)."""
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    tenant.status = "active"
    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="tenant.unsuspend",
        target=tenant_id,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
    )
    await db.commit()
    return {"ok": True, "tenantId": tenant_id, "status": tenant.status}


@router.post("/tenants/{tenant_id}/override-plan")
async def override_tenant_plan(
    tenant_id: str,
    body: PlanOverrideBody,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Override a tenant's plan or browser cap (requires WebAuthn step-up)."""
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    tenant.planOverride = body.plan_override
    if body.browser_minutes_cap is not None:
        tenant.browserMinutesCap = body.browser_minutes_cap
    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="tenant.override_plan",
        target=tenant_id,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json=body.model_dump(),
    )
    await db.commit()
    return {
        "ok": True,
        "tenantId": tenant_id,
        "planOverride": tenant.planOverride,
        "browserMinutesCap": tenant.browserMinutesCap,
    }


@router.get("/flags")
async def list_flags(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """List all FeatureFlag kill switches."""
    rows = (await db.execute(select(FeatureFlag).order_by(FeatureFlag.key))).scalars().all()
    return {
        "flags": [
            {
                "key": f.key,
                "enabled": f.enabled,
                "tenantOverrideJson": f.tenantOverrideJson,
                "updatedAt": f.updatedAt.isoformat(),
            }
            for f in rows
        ]
    }


@router.put("/flags/{key}")
async def update_flag(
    key: str,
    body: FlagToggleBody,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Toggle a kill switch in Postgres and sync to Redis."""
    flag = (
        await db.execute(select(FeatureFlag).where(FeatureFlag.key == key))
    ).scalar_one_or_none()
    if flag is None:
        flag = FeatureFlag(
            key=key,
            enabled=body.enabled,
            tenantOverrideJson=body.tenant_override_json or {},
        )
        db.add(flag)
    else:
        flag.enabled = body.enabled
        if body.tenant_override_json is not None:
            flag.tenantOverrideJson = body.tenant_override_json

    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="flag.update",
        target=key,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json={"enabled": body.enabled},
    )
    await db.commit()

    redis_client = getattr(request.app.state, "redis", None)
    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set(f"flag:{key}", "1" if body.enabled else "0", ex=300)

    return {"ok": True, "key": key, "enabled": flag.enabled}


@router.get("/audit")
async def list_audit_logs(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = 50,
) -> dict[str, Any]:
    """Return recent OwnerAuditLog entries."""
    clamped = max(1, min(limit, 200))
    rows = (
        (
            await db.execute(
                select(OwnerAuditLog).order_by(OwnerAuditLog.createdAt.desc()).limit(clamped)
            )
        )
        .scalars()
        .all()
    )
    return {
        "entries": [
            {
                "id": r.id,
                "actor": r.actor,
                "action": r.action,
                "target": r.target,
                "prevHash": r.prevHash,
                "rowHash": r.rowHash,
                "createdAt": r.createdAt.isoformat(),
            }
            for r in rows
        ]
    }


@router.get("/audit/verify")
async def verify_audit_logs(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Verify hash-chain integrity across all OwnerAuditLog rows."""
    rows = (
        (
            await db.execute(
                select(OwnerAuditLog).order_by(
                    OwnerAuditLog.createdAt.asc(), OwnerAuditLog.id.asc()
                )
            )
        )
        .scalars()
        .all()
    )
    valid, checked = verify_audit_chain_rows(list(rows))
    return {"valid": valid, "checkedRows": checked}


@router.get("/secrets")
async def list_platform_secrets(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """List PlatformSecret metadata only (lastFour, keyVersion, updatedBy; never plaintext)."""
    rows = (await db.execute(select(PlatformSecret).order_by(PlatformSecret.name))).scalars().all()
    return {
        "secrets": [
            {
                "name": s.name,
                "lastFour": s.lastFour,
                "keyVersion": s.keyVersion,
                "updatedBy": s.updatedBy,
                "updatedAt": s.updatedAt.isoformat(),
            }
            for s in rows
        ]
    }


@router.put("/secrets/{name}")
async def upsert_platform_secret(
    name: str,
    body: PlatformSecretBody,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Envelope-encrypt and store a PlatformSecret (requires WebAuthn step-up)."""
    envelope = encrypt_platform_secret(body.value)
    existing = (
        await db.execute(select(PlatformSecret).where(PlatformSecret.name == name))
    ).scalar_one_or_none()
    if existing is None:
        existing = PlatformSecret(
            id=new_id(),
            name=name,
            ciphertext=envelope.ciphertext,
            iv=envelope.iv,
            authTag=envelope.auth_tag,
            wrappedDek=envelope.wrapped_dek,
            keyVersion=envelope.key_version,
            lastFour=envelope.last_four,
            updatedBy=owner.email,
        )
        db.add(existing)
    else:
        existing.ciphertext = envelope.ciphertext
        existing.iv = envelope.iv
        existing.authTag = envelope.auth_tag
        existing.wrappedDek = envelope.wrapped_dek
        existing.keyVersion = existing.keyVersion + 1
        existing.lastFour = envelope.last_four
        existing.updatedBy = owner.email

    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="platform_secret.upsert",
        target=name,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json={"lastFour": envelope.last_four},
    )
    await db.commit()
    return {
        "ok": True,
        "name": name,
        "lastFour": existing.lastFour,
        "keyVersion": existing.keyVersion,
    }


@router.get("/plans")
async def list_plans(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """List all owner-managed Plans, their immutable PlanVersions, and subscriber counts."""
    plans = (await db.execute(select(Plan).order_by(Plan.sortOrder.asc()))).scalars().all()
    versions = (
        (await db.execute(select(PlanVersion).order_by(PlanVersion.version.desc()))).scalars().all()
    )
    sub_counts_rows = (
        await db.execute(
            select(Subscription.planVersionId, func.count(Subscription.id)).group_by(
                Subscription.planVersionId
            )
        )
    ).all()
    sub_counts = {pv_id: int(cnt) for pv_id, cnt in sub_counts_rows}

    return {
        "plans": [
            {
                "id": p.id,
                "key": p.key,
                "name": p.name,
                "status": p.status,
                "versions": [
                    {
                        "id": v.id,
                        "version": v.version,
                        "priceInrPaise": v.priceInrPaise,
                        "priceUsdCents": v.priceUsdCents,
                        "limitsJson": v.limitsJson,
                        "subscriberCount": sub_counts.get(v.id, 0),
                        "effectiveFrom": v.effectiveFrom.isoformat(),
                    }
                    for v in versions
                    if v.planId == p.id
                ],
            }
            for p in plans
        ]
    }


@router.post("/plans/{plan_key}/versions")
async def publish_plan_version(
    plan_key: str,
    body: PlanVersionBody,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Publish a new immutable PlanVersion (grandfathers existing subscribers)."""
    try:
        pv = await create_plan_version(
            db,
            plan_key=plan_key,
            price_inr_paise=body.price_inr_paise,
            price_usd_cents=body.price_usd_cents,
            limits_json=body.limits_json,
            gateway_plan_ids_json=body.gateway_plan_ids_json,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="plan.publish_version",
        target=f"{plan_key}:v{pv.version}",
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json={"priceInrPaise": pv.priceInrPaise, "priceUsdCents": pv.priceUsdCents},
    )
    await db.commit()
    return {
        "ok": True,
        "planKey": plan_key,
        "version": pv.version,
        "planVersionId": pv.id,
    }


@router.get("/tenants/{tenant_id}/support")
async def tenant_support_view(
    tenant_id: str,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return redacted diagnostics when the tenant has an active SupportGrant."""
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    grant = await get_active_grant(db, tenant_id)
    if grant is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active support grant",
        )

    view = await build_support_view(db, tenant_id=tenant_id, scope=grant.scope)
    await append_tenant_access_log(
        db,
        tenant_id=tenant_id,
        actor=owner.email,
        action="support.view",
        grant_id=grant.id,
    )
    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="support.view",
        target=tenant_id,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json={"grantId": grant.id, "scope": grant.scope},
    )
    await db.commit()
    return {"grantId": grant.id, "scope": grant.scope, "view": view}


@router.get("/fleet")
async def list_fleet_sessions(
    _owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Content-free cross-tenant browser session telemetry for Owner HQ."""
    rows = (
        (
            await db.execute(
                select(BrowserSession)
                .where(BrowserSession.status.not_in(tuple(TERMINAL_SESSION_STATUSES)))
                .order_by(BrowserSession.startedAt.desc())
                .limit(100)
            )
        )
        .scalars()
        .all()
    )
    now = datetime.now(UTC)
    sessions = []
    for row in rows:
        age_sec = int((now - row.startedAt).total_seconds()) if row.startedAt else 0
        sessions.append(
            {
                "id": row.id,
                "tenantId": row.tenantId,
                "site": row.site,
                "status": row.status,
                "provider": row.provider,
                "startedAt": row.startedAt.isoformat() if row.startedAt else "",
                "ageSeconds": age_sec,
            }
        )
    return {"sessions": sessions, "count": len(sessions)}


@router.post("/fleet/sessions/{session_id}/kill")
async def kill_fleet_session(
    session_id: str,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner_stepup)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Kill a browser session from Owner HQ (passkey step-up required)."""
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    redis_client = getattr(request.app.state, "redis", None)
    set_current_tenant_id(session_row.tenantId)
    try:
        result = await send_session_command(db, redis_client, session_id, "kill")
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    await append_owner_audit_log(
        db,
        actor=owner.email,
        action="fleet.kill_session",
        target=session_id,
        ip=get_trusted_client_ip(request),
        ua=request.headers.get("user-agent", ""),
        details_json={"tenantId": session_row.tenantId, "site": session_row.site},
    )
    await db.commit()
    return {"ok": True, "sessionId": session_id, "result": result}
