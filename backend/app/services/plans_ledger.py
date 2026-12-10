"""
File: plans_ledger.py
Description: Capability-based entitlements, immutable PlanVersion catalog, append-only CreditLedger,
             and platform daily spend breaker for JARVIS v13.

Responsibilities:
    - Resolve `get_entitlements(tenant_id)` from Subscription -> PlanVersion + overrides + flags.
    - Cache entitlements for 60s under `t:{tenant_id}:ent`.
    - Enforce append-only `CreditLedger` reserve/settle semantics with idempotency keys.
    - Trip `managed_ai_enabled=false` when platform daily managed spend crosses threshold.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import contextlib
import json
from dataclasses import asdict, dataclass
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.base import new_id, utc_now
from app.db.models.billing_v13 import CreditLedger, Plan, PlanVersion, Subscription
from app.db.models.platform import FeatureFlag
from app.db.models.tenant import Tenant

ENTITLEMENTS_TTL_SECONDS = 60


@dataclass(frozen=True, slots=True)
class TenantEntitlements:
    """Resolved capability limits for a tenant (never keyed on tier names in app logic)."""

    tenant_id: str
    status: str
    can_use_browser: bool
    max_concurrent_browsers: int
    browser_minutes_cap: int
    vector_chunks_cap: int
    managed_credits_cap: int
    telegram_voice_seconds: int
    public_recruiter_ai_daily: int
    managed_ai_enabled: bool
    browser_enabled: bool


def entitlements_cache_key(tenant_id: str) -> str:
    """Return tenant-prefixed Redis key for cached entitlements."""
    return f"t:{tenant_id}:ent"


async def invalidate_entitlements_cache(redis_client: Redis | None, tenant_id: str) -> None:
    """Bust `t:{tenant_id}:ent` on any billing, plan, or flag change."""
    if redis_client is None:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.delete(entitlements_cache_key(tenant_id))


async def get_entitlements(
    db: AsyncSession,
    redis_client: Redis | None,
    tenant_id: str,
) -> TenantEntitlements:
    """Resolve server-side capability entitlements with 60s Redis cache."""
    if redis_client is not None:
        try:
            cached = await redis_client.get(entitlements_cache_key(tenant_id))
            if cached:
                return TenantEntitlements(**json.loads(cached))
        except (RedisError, OSError, TypeError, ValueError):
            pass

    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if tenant is None:
        return TenantEntitlements(
            tenant_id=tenant_id,
            status="missing",
            can_use_browser=False,
            max_concurrent_browsers=0,
            browser_minutes_cap=0,
            vector_chunks_cap=500,
            managed_credits_cap=0,
            telegram_voice_seconds=0,
            public_recruiter_ai_daily=0,
            managed_ai_enabled=False,
            browser_enabled=False,
        )

    sub = (
        await db.execute(select(Subscription).where(Subscription.tenantId == tenant_id))
    ).scalar_one_or_none()

    limits: dict[str, Any] = {}
    if sub is not None:
        pv = (
            await db.execute(select(PlanVersion).where(PlanVersion.id == sub.planVersionId))
        ).scalar_one_or_none()
        if pv is not None:
            limits = dict(pv.limitsJson or {})

    if not limits:
        # Fallback to latest PlanVersion matching planOverride or planTier
        target_key = (tenant.planOverride or tenant.planTier or "starter").lower()
        plan = (await db.execute(select(Plan).where(Plan.key == target_key))).scalar_one_or_none()
        if plan is not None:
            pv = (
                await db.execute(
                    select(PlanVersion)
                    .where(PlanVersion.planId == plan.id)
                    .order_by(PlanVersion.version.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            if pv is not None:
                limits = dict(pv.limitsJson or {})

    # Per-tenant limitsJson overrides take precedence
    if tenant.limitsJson:
        limits.update(tenant.limitsJson)

    flags = {
        f.key: f.enabled
        for f in (
            await db.execute(
                select(FeatureFlag).where(
                    FeatureFlag.key.in_(["browser_enabled", "managed_ai_enabled"])
                )
            )
        )
        .scalars()
        .all()
    }
    is_active = tenant.status == "active"
    browser_flag = flags.get("browser_enabled", True)
    managed_flag = flags.get("managed_ai_enabled", True)

    ent = TenantEntitlements(
        tenant_id=tenant_id,
        status=tenant.status,
        can_use_browser=is_active and browser_flag and bool(limits.get("docker_browser", False)),
        max_concurrent_browsers=int(limits.get("max_concurrent_browsers", 0)),
        browser_minutes_cap=int(limits.get("browser_minutes_cap", tenant.browserMinutesCap or 0)),
        vector_chunks_cap=int(limits.get("vector_chunks", 2000)),
        managed_credits_cap=int(limits.get("managed_credits", 40)),
        telegram_voice_seconds=int(limits.get("telegram_voice_seconds", 0)),
        public_recruiter_ai_daily=int(limits.get("public_recruiter_ai_daily", 0)),
        managed_ai_enabled=is_active and managed_flag,
        browser_enabled=is_active and browser_flag,
    )

    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set(
                entitlements_cache_key(tenant_id),
                json.dumps(asdict(ent)),
                ex=ENTITLEMENTS_TTL_SECONDS,
            )
    return ent


async def get_credit_balance(db: AsyncSession, tenant_id: str) -> int:
    """Return current CreditLedger balance for a tenant."""
    total = (
        await db.execute(
            select(func.coalesce(func.sum(CreditLedger.amountCredits), 0)).where(
                CreditLedger.tenantId == tenant_id
            )
        )
    ).scalar_one()
    return int(total or 0)


async def reserve_credits(
    db: AsyncSession,
    *,
    tenant_id: str,
    estimate: int,
    idempotency_key: str,
    reference_id: str = "",
) -> bool:
    """Reserve estimated credits before a managed LLM call; returns False if balance < estimate."""
    if estimate <= 0:
        return True
    existing = (
        await db.execute(select(CreditLedger).where(CreditLedger.idempotencyKey == idempotency_key))
    ).scalar_one_or_none()
    if existing is not None:
        return True

    balance = await get_credit_balance(db, tenant_id)
    if balance < estimate:
        return False

    db.add(
        CreditLedger(
            id=new_id(),
            tenantId=tenant_id,
            entryType="reserve",
            amountCredits=-estimate,
            idempotencyKey=idempotency_key,
            referenceId=reference_id,
        )
    )
    await db.flush()
    return True


async def settle_credits(
    db: AsyncSession,
    *,
    tenant_id: str,
    reserved: int,
    actual: int,
    idempotency_key: str,
    reference_id: str = "",
) -> int:
    """Settle actual token cost against a prior reservation (refunding unused or charging delta)."""
    delta = reserved - actual
    if delta == 0:
        return 0
    existing = (
        await db.execute(select(CreditLedger).where(CreditLedger.idempotencyKey == idempotency_key))
    ).scalar_one_or_none()
    if existing is not None:
        return existing.amountCredits

    db.add(
        CreditLedger(
            id=new_id(),
            tenantId=tenant_id,
            entryType="settle",
            amountCredits=delta,
            idempotencyKey=idempotency_key,
            referenceId=reference_id,
        )
    )
    await db.flush()
    return delta


async def check_platform_spend_breaker(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    daily_spend_cents: int,
    breaker_limit_cents: int,
) -> bool:
    """Trip `managed_ai_enabled=false` when daily managed AI spend exceeds threshold."""
    if daily_spend_cents < breaker_limit_cents:
        return False
    flag = (
        await db.execute(select(FeatureFlag).where(FeatureFlag.key == "managed_ai_enabled"))
    ).scalar_one_or_none()
    if flag is None:
        flag = FeatureFlag(key="managed_ai_enabled", enabled=False)
        db.add(flag)
    else:
        flag.enabled = False
    await db.flush()
    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set("flag:managed_ai_enabled", "0", ex=300)
    return True


async def create_plan_version(
    db: AsyncSession,
    *,
    plan_key: str,
    price_inr_paise: int,
    price_usd_cents: int,
    limits_json: dict[str, Any],
    gateway_plan_ids_json: dict[str, Any] | None = None,
) -> PlanVersion:
    """Publish a new immutable PlanVersion so existing subscribers are grandfathered."""
    plan = (await db.execute(select(Plan).where(Plan.key == plan_key))).scalar_one_or_none()
    if plan is None:
        raise ValueError(f"Unknown plan key: {plan_key}")

    max_ver = (
        await db.execute(
            select(func.coalesce(func.max(PlanVersion.version), 0)).where(
                PlanVersion.planId == plan.id
            )
        )
    ).scalar_one()
    pv = PlanVersion(
        id=new_id(),
        planId=plan.id,
        version=int(max_ver) + 1,
        priceInrPaise=price_inr_paise,
        priceUsdCents=price_usd_cents,
        limitsJson=limits_json,
        gatewayPlanIdsJson=gateway_plan_ids_json or {},
        effectiveFrom=utc_now(),
    )
    db.add(pv)
    await db.flush()
    return pv
