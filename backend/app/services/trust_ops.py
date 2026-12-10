"""
File: trust_ops.py
Description: JARVIS v13 consented support grants, tenant access log, and redacted owner support view.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, set_current_tenant_id
from app.db.models.base import new_id, utc_now
from app.db.models.jarvis import TurnFailure
from app.db.models.platform import TenantHealth, TenantUsageDaily
from app.db.models.tenant import Tenant
from app.db.models.trust import SupportGrant, TenantAccessLog, UserConsent

VALID_GRANT_SCOPES = frozenset({"diagnostics", "diagnostics+traces"})
MIN_GRANT_HOURS = 1
MAX_GRANT_HOURS = 24


async def _bind_tenant_rls(db: AsyncSession, tenant_id: str) -> None:
    """Set transaction-local RLS tenant context for trust table queries."""
    set_current_tenant_id(tenant_id)
    await db.execute(
        text("SELECT set_config('app.current_tenant_id', :tid, true)"),
        {"tid": tenant_id},
    )


async def get_active_grant(db: AsyncSession, tenant_id: str) -> SupportGrant | None:
    """Return the active SupportGrant for a tenant, if any."""
    await _bind_tenant_rls(db, tenant_id)
    now = utc_now()
    return (
        await db.execute(
            select(SupportGrant)
            .where(
                SupportGrant.tenantId == tenant_id,
                SupportGrant.revokedAt.is_(None),
                SupportGrant.expiresAt > now,
            )
            .order_by(SupportGrant.createdAt.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def create_support_grant(
    db: AsyncSession,
    *,
    tenant_id: str,
    scope: str,
    hours: int,
) -> SupportGrant:
    """Create a time-bounded support grant; revoke any other active grant for the tenant."""
    norm_scope = scope.strip()
    if norm_scope not in VALID_GRANT_SCOPES:
        raise ValueError(f"Invalid scope: {scope}")
    clamped_hours = max(MIN_GRANT_HOURS, min(MAX_GRANT_HOURS, int(hours)))

    await _bind_tenant_rls(db, tenant_id)
    now = utc_now()

    await db.execute(
        update(SupportGrant)
        .where(
            SupportGrant.tenantId == tenant_id,
            SupportGrant.revokedAt.is_(None),
            SupportGrant.expiresAt > now,
        )
        .values(revokedAt=now)
    )

    row = SupportGrant(
        id=new_id(),
        tenantId=tenant_id,
        scope=norm_scope,
        expiresAt=now + timedelta(hours=clamped_hours),
    )
    db.add(row)
    await db.flush()
    return row


async def revoke_support_grant(db: AsyncSession, *, tenant_id: str) -> bool:
    """Revoke the active support grant for a tenant."""
    grant = await get_active_grant(db, tenant_id)
    if grant is None:
        return False
    grant.revokedAt = utc_now()
    await db.flush()
    return True


async def append_tenant_access_log(
    db: AsyncSession,
    *,
    tenant_id: str,
    actor: str,
    action: str,
    grant_id: str = "",
) -> TenantAccessLog:
    """Record a tenant-visible owner/support read."""
    await _bind_tenant_rls(db, tenant_id)
    row = TenantAccessLog(
        id=new_id(),
        tenantId=tenant_id,
        actor=actor,
        action=action,
        grantId=grant_id,
    )
    db.add(row)
    await db.flush()
    return row


async def list_tenant_access_log(
    db: AsyncSession,
    tenant_id: str,
    *,
    limit: int = 50,
) -> list[TenantAccessLog]:
    """List recent access log entries for the authenticated tenant."""
    await _bind_tenant_rls(db, tenant_id)
    return list(
        (
            await db.execute(
                select(TenantAccessLog)
                .where(TenantAccessLog.tenantId == tenant_id)
                .order_by(TenantAccessLog.createdAt.desc())
                .limit(max(1, min(limit, 200)))
            )
        )
        .scalars()
        .all()
    )


async def upsert_user_consent(
    db: AsyncSession,
    *,
    tenant_id: str,
    product_updates: bool | None = None,
    marketing: bool | None = None,
    tos_version: str | None = None,
    privacy_version: str | None = None,
) -> UserConsent:
    """Create or update UserConsent for a tenant."""
    await _bind_tenant_rls(db, tenant_id)
    existing = (
        await db.execute(select(UserConsent).where(UserConsent.tenantId == tenant_id))
    ).scalar_one_or_none()
    if existing is None:
        row = UserConsent(
            id=new_id(),
            tenantId=tenant_id,
            productUpdates=bool(product_updates),
            marketing=bool(marketing),
            tosVersion=tos_version or "1.0",
            privacyVersion=privacy_version or "1.0",
        )
        db.add(row)
        await db.flush()
        return row

    if product_updates is not None:
        existing.productUpdates = product_updates
    if marketing is not None:
        existing.marketing = marketing
    if tos_version is not None:
        existing.tosVersion = tos_version
    if privacy_version is not None:
        existing.privacyVersion = privacy_version
    existing.updatedAt = utc_now()
    await db.flush()
    return existing


async def get_user_consent(db: AsyncSession, tenant_id: str) -> UserConsent | None:
    """Load UserConsent for tenant."""
    await _bind_tenant_rls(db, tenant_id)
    return (
        await db.execute(select(UserConsent).where(UserConsent.tenantId == tenant_id))
    ).scalar_one_or_none()


async def build_support_view(
    db: AsyncSession,
    *,
    tenant_id: str,
    scope: str,
) -> dict[str, Any]:
    """Build redacted diagnostics payload (no keys, finance amounts, mail, or browser pixels)."""
    await _bind_tenant_rls(db, tenant_id)

    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    health = (
        await db.execute(select(TenantHealth).where(TenantHealth.tenantId == tenant_id))
    ).scalar_one_or_none()
    usage_row = (
        await db.execute(
            select(TenantUsageDaily)
            .where(TenantUsageDaily.tenantId == tenant_id)
            .order_by(TenantUsageDaily.day.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    jarvis_row = await get_jarvis_settings(db, tenant_id=tenant_id)

    payload: dict[str, Any] = {
        "tenantId": tenant_id,
        "scope": scope,
        "viewedAt": datetime.now(UTC).isoformat(),
        "account": {
            "slug": tenant.slug if tenant else "",
            "status": tenant.status if tenant else "unknown",
            "planTier": tenant.planTier if tenant else "",
            "timezone": getattr(tenant, "region", None) or "",
        },
        "channels": {
            "googleLinked": bool(health.googleLinked) if health else False,
            "telegramLinked": bool(health.telegramLinked) if health else False,
        },
        "ai": {
            "lastErrorCode": health.lastErrorCode if health else "",
            "managedCallsToday": usage_row.managedCalls if usage_row else 0,
            "byokCallsToday": usage_row.byokCalls if usage_row else 0,
            "errorCountToday": usage_row.errorCount if usage_row else 0,
        },
        "settingsShape": {
            "assistantName": jarvis_row.assistantName if jarvis_row else "",
            "orchestrationMode": jarvis_row.orchestrationMode if jarvis_row else "",
            "aiKeyMode": jarvis_row.aiKeyMode if jarvis_row else "byok",
            "behaviorStyleTone": jarvis_row.behaviorStyleTone if jarvis_row else "",
        },
        "storage": {
            "vectorChunks": health.vectorChunks if health else 0,
            "pgRowsCount": health.pgRowsCount if health else 0,
            "b2Bytes": health.b2Bytes if health else 0,
        },
    }

    if scope == "diagnostics+traces":
        failures = (
            (
                await db.execute(
                    select(TurnFailure)
                    .where(TurnFailure.tenantId == tenant_id)
                    .order_by(TurnFailure.createdAt.desc())
                    .limit(15)
                )
            )
            .scalars()
            .all()
        )
        payload["traces"] = [
            {
                "errorKind": f.errorKind,
                "agentName": f.agentName or "",
                "provider": f.provider or "",
                "model": f.model or "",
                "createdAt": f.createdAt.isoformat(),
            }
            for f in failures
        ]

    return payload
