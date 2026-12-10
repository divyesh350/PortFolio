"""
File: abuse_rules.py
Description: Automatic abuse and anomaly responses for JARVIS v13 (tenant-namespaced Redis keys).

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import contextlib
import json
from dataclasses import dataclass

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.services.plans_ledger import TenantEntitlements

BROWSER_DAILY_NORM_FACTOR = 3
STORAGE_CAP_BLOCK_RATIO = 0.9
MANAGED_SPEND_OUTLIER_MULTIPLIER = 3


@dataclass(frozen=True, slots=True)
class AbuseDecision:
    """Outcome of a tenant abuse signal evaluation."""

    allowed: bool
    code: str
    message: str = ""


def tenant_abuse_key(tenant_id: str, suffix: str) -> str:
    """Redis key prefix for per-tenant abuse state."""
    return f"t:{tenant_id}:abuse:{suffix}"


def evaluate_browser_minutes_anomaly(
    *,
    minutes_used_today: int,
    daily_norm_minutes: int,
) -> AbuseDecision:
    """Throttle when browser minutes exceed 3x the plan daily norm."""
    norm = max(1, daily_norm_minutes)
    if minutes_used_today > norm * BROWSER_DAILY_NORM_FACTOR:
        return AbuseDecision(
            allowed=False,
            code="browser_minutes_outlier",
            message="Browser usage exceeded the daily safety threshold. New sessions are paused.",
        )
    return AbuseDecision(allowed=True, code="ok")


def evaluate_storage_cap(
    *,
    vector_chunks: int,
    vector_cap: int,
) -> AbuseDecision:
    """Block new embeddings when storage is at or above 90% of tenant vector cap."""
    cap = max(1, vector_cap)
    if vector_chunks >= int(cap * STORAGE_CAP_BLOCK_RATIO):
        return AbuseDecision(
            allowed=False,
            code="storage_cap_near_limit",
            message="Vector storage is near capacity. Prune embeddings before adding more.",
        )
    return AbuseDecision(allowed=True, code="ok")


def evaluate_managed_spend_outlier(
    *,
    tenant_spend_cents: int,
    percentile_95_cents: int,
) -> AbuseDecision:
    """Pause managed credits when spend exceeds 3x the 95th percentile baseline."""
    baseline = max(1, percentile_95_cents)
    if tenant_spend_cents > baseline * MANAGED_SPEND_OUTLIER_MULTIPLIER:
        return AbuseDecision(
            allowed=False,
            code="managed_spend_outlier",
            message="Managed AI credits are temporarily paused due to unusual spend.",
        )
    return AbuseDecision(allowed=True, code="ok")


async def mark_owner_abuse_alert(
    redis_client: Redis | None,
    tenant_id: str,
    alert_code: str,
) -> None:
    """Set a short-lived owner alert key for HQ dashboards."""
    if redis_client is None:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.set(
            tenant_abuse_key(tenant_id, f"alert:{alert_code}"),
            "1",
            ex=86400,
        )


async def check_browser_launch_allowed(
    redis_client: Redis | None,
    *,
    tenant_id: str,
    entitlements: TenantEntitlements,
    minutes_used_today: int,
) -> AbuseDecision:
    """Combined browser preflight abuse gate."""
    daily_norm = (
        max(30, entitlements.browser_minutes_cap // 30) if entitlements.browser_minutes_cap else 30
    )
    decision = evaluate_browser_minutes_anomaly(
        minutes_used_today=minutes_used_today,
        daily_norm_minutes=daily_norm,
    )
    if not decision.allowed:
        await mark_owner_abuse_alert(redis_client, tenant_id, decision.code)
    return decision


async def check_embedding_ingest_allowed(
    redis_client: Redis | None,
    *,
    tenant_id: str,
    vector_chunks: int,
    entitlements: TenantEntitlements,
) -> AbuseDecision:
    """Gate vault/brain embedding writes when vector storage is near cap."""
    decision = evaluate_storage_cap(
        vector_chunks=vector_chunks,
        vector_cap=entitlements.vector_chunks_cap,
    )
    if not decision.allowed:
        await mark_owner_abuse_alert(redis_client, tenant_id, decision.code)
    return decision


async def check_public_recruiter_slug_allowed(
    redis_client: Redis | None,
    *,
    slug: str,
    daily_cap: int,
) -> tuple[bool, int]:
    """Per-slug daily Recruiter AI cap (in addition to per-IP limits)."""
    if redis_client is None or daily_cap <= 0:
        return True, daily_cap
    key = f"public_recruiter:{slug}:day"
    try:
        count = int(await redis_client.incr(key))
        if count == 1:
            await redis_client.expire(key, 86400)
        remaining = max(0, daily_cap - count)
        return count <= daily_cap, remaining
    except (RedisError, OSError, TypeError, ValueError):
        return True, daily_cap


async def pause_tenant_managed_credits_redis(
    redis_client: Redis | None,
    tenant_id: str,
    *,
    reason: str,
) -> None:
    """Record managed-credit pause for entitlements resolution."""
    if redis_client is None:
        return
    payload = json.dumps({"reason": reason})
    with contextlib.suppress(RedisError, OSError):
        await redis_client.set(tenant_abuse_key(tenant_id, "managed_pause"), payload, ex=86400 * 7)


async def is_managed_paused(redis_client: Redis | None, tenant_id: str) -> bool:
    """Return True when managed credits are paused for abuse."""
    if redis_client is None:
        return False
    with contextlib.suppress(RedisError, OSError):
        val = await redis_client.get(tenant_abuse_key(tenant_id, "managed_pause"))
        return bool(val)
    return False


def daily_browser_norm_from_entitlements(entitlements: TenantEntitlements) -> int:
    """Derive a reasonable daily browser minute norm from monthly cap."""
    cap = entitlements.browser_minutes_cap
    if cap <= 0:
        return 30
    return max(30, cap // 30)
