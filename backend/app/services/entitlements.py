"""
File: entitlements.py
Description: SaaS tier entitlement guards, slug validation, and browser minute metering.

Responsibilities:
    - Validate Tenant slugs against reserved system paths (`admin`, `api`, `u`, etc.).
    - Enforce Starter / Pro / Ultra capability quotas (Docker browser, concurrent sessions, minutes).
    - Track `browserMinutesUsed` against `browserMinutesCap` with 80% warning & 100% auto-pause.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.tenant import Tenant

RESERVED_TENANT_SLUGS: frozenset[str] = frozenset(
    {
        "admin",
        "api",
        "login",
        "onboarding",
        "pricing",
        "billing",
        "u",
        "auth",
        "static",
        "public",
        "health",
        "ws",
        "default",
    }
)

_SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$")

PLAN_CAPS: dict[str, dict[str, int | bool | str]] = {
    "starter": {
        "docker_browser": False,
        "max_concurrent_browsers": 0,
        "browser_minutes_cap": 0,
        "brain_chunks_cap": 500,
        "resumes_cap": 1,
        "ai_key_mode": "byok",
    },
    "pro": {
        "docker_browser": True,
        "max_concurrent_browsers": 1,
        "browser_minutes_cap": 900,
        "brain_chunks_cap": 50_000,
        "resumes_cap": 100,
        "ai_key_mode": "byok",
    },
    "ultra": {
        "docker_browser": True,
        "max_concurrent_browsers": 2,
        "browser_minutes_cap": 180,
        "brain_chunks_cap": 250_000,
        "resumes_cap": 500,
        "ai_key_mode": "managed",
    },
}


@dataclass(frozen=True, slots=True)
class EntitlementDecision:
    """Result of evaluating a tenant entitlement check."""

    allowed: bool
    plan_tier: str
    code: str
    reason: str
    max_concurrent_browsers: int = 1
    warning_pct: int | None = None
    upgrade_cta: str | None = None


def is_valid_tenant_slug(slug: str) -> bool:
    """Return True if slug is syntactically valid and not a reserved system route."""
    norm = (slug or "").strip().lower()
    if not norm or norm in RESERVED_TENANT_SLUGS:
        return False
    return bool(_SLUG_RE.match(norm))


async def get_or_create_tenant(db: AsyncSession, tenant_id: str = "default") -> Tenant:
    """Load `Tenant` by ID or provision a safe default row if absent."""
    tid = (tenant_id or "default").strip() or "default"
    row = (await db.execute(select(Tenant).where(Tenant.id == tid))).scalar_one_or_none()
    if row is not None:
        return row
    is_default = tid == "default"
    row = Tenant(
        id=tid,
        slug="default" if is_default else tid.lower()[:30],
        planTier="ultra" if is_default else "starter",
        billingStatus="active" if is_default else "trialing",
        aiKeyMode="byok",
        browserMinutesCap=9999 if is_default else 0,
    )
    db.add(row)
    await db.flush()
    return row


async def check_tenant_entitlement(
    db: AsyncSession,
    tenant_id: str,
    capability: str,
) -> EntitlementDecision:
    """Enforce SaaS tier entitlements (`starter` / `pro` / `ultra`) when SAAS_MODE=true."""
    settings = get_settings()
    tid = (tenant_id or "default").strip() or "default"
    if not settings.saas_mode and tid == "default":
        return EntitlementDecision(
            allowed=True,
            plan_tier="ultra",
            code="OK",
            reason="Self-hosted owner mode.",
            max_concurrent_browsers=2,
        )

    tenant = await get_or_create_tenant(db, tid)
    tier = (tenant.planTier or "starter").lower()
    caps = PLAN_CAPS.get(tier, PLAN_CAPS["starter"])
    max_conc = int(caps["max_concurrent_browsers"])

    if capability == "docker_browser":
        if not bool(caps["docker_browser"]):
            return EntitlementDecision(
                allowed=False,
                plan_tier=tier,
                code="UPGRADE_REQUIRED",
                reason=(
                    "Launch in your own browser for free, or upgrade to Pro ($19/mo) "
                    "to run inside your live isolated Docker browser."
                ),
                max_concurrent_browsers=0,
                upgrade_cta="/admin/settings#billing",
            )
        cap = int(tenant.browserMinutesCap or 0)
        used = int(tenant.browserMinutesUsed or 0)
        if cap > 0 and used >= cap:
            return EntitlementDecision(
                allowed=False,
                plan_tier=tier,
                code="BROWSER_QUOTA_EXCEEDED",
                reason=(
                    f"Monthly browser quota reached ({used}/{cap} mins). "
                    "Upgrade to Ultra or add a metered top-up to resume."
                ),
                max_concurrent_browsers=max_conc,
                warning_pct=100,
                upgrade_cta="/admin/settings#billing",
            )
        warn = 80 if (cap > 0 and used >= int(cap * 0.8)) else None
        return EntitlementDecision(
            allowed=True,
            plan_tier=tier,
            code="OK",
            reason="Entitled",
            max_concurrent_browsers=max_conc,
            warning_pct=warn,
        )

    return EntitlementDecision(
        allowed=True,
        plan_tier=tier,
        code="OK",
        reason="Entitled",
        max_concurrent_browsers=max_conc,
    )


async def record_browser_minutes(
    db: AsyncSession,
    tenant_id: str,
    minutes: int,
) -> int:
    """Increment `Tenant.browserMinutesUsed` and return the updated count."""
    if minutes <= 0:
        return 0
    tenant = await get_or_create_tenant(db, tenant_id)
    tenant.browserMinutesUsed = int(tenant.browserMinutesUsed or 0) + int(minutes)
    await db.commit()
    return tenant.browserMinutesUsed
