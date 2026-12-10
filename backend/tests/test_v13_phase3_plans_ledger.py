"""
File: test_v13_phase3_plans_ledger.py
Description: Verify JARVIS v13 Phase 3 capability entitlements, per-tenant cooldown namespacing,
             and 0008_billing_ledger FORCE RLS enforcement.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path

import pytest

from app.router.circuit_breaker import get_cooldown_key
from app.services.plans_ledger import (
    TenantEntitlements,
    entitlements_cache_key,
    get_entitlements,
    invalidate_entitlements_cache,
)
from tests.fakes import FakeRedis


def test_cooldown_keys_are_namespaced_per_tenant() -> None:
    """Tenant A's BYOK 429 cooldown must never collide with Tenant B."""
    k_a = get_cooldown_key("groq", "llama-3.3-70b", tenant_id="tenant_a")
    k_b = get_cooldown_key("groq", "llama-3.3-70b", tenant_id="tenant_b")
    assert k_a == "t:tenant_a:cooldown:groq:llama-3.3-70b"
    assert k_b == "t:tenant_b:cooldown:groq:llama-3.3-70b"
    assert k_a != k_b


@pytest.mark.asyncio
async def test_entitlements_cache_hit_and_invalidation() -> None:
    """get_entitlements reads `t:{id}:ent` from Redis and invalidates cleanly."""
    redis = FakeRedis()
    sample = TenantEntitlements(
        tenant_id="tenant_a",
        status="active",
        can_use_browser=True,
        max_concurrent_browsers=1,
        browser_minutes_cap=900,
        vector_chunks_cap=10_000,
        managed_credits_cap=200,
        telegram_voice_seconds=120,
        public_recruiter_ai_daily=50,
        managed_ai_enabled=True,
        browser_enabled=True,
    )
    await redis.set(entitlements_cache_key("tenant_a"), json.dumps(asdict(sample)), ex=60)

    resolved = await get_entitlements(None, redis, "tenant_a")  # type: ignore[arg-type]
    assert resolved == sample
    assert resolved.can_use_browser is True
    assert resolved.vector_chunks_cap == 10_000

    await invalidate_entitlements_cache(redis, "tenant_a")  # type: ignore[arg-type]
    assert await redis.get(entitlements_cache_key("tenant_a")) is None


def test_0008_billing_tables_have_force_rls() -> None:
    """0008_billing_ledger must enforce FORCE ROW LEVEL SECURITY on Subscription & CreditLedger."""
    m0008 = (
        Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0008_billing_ledger.py"
    ).read_text(encoding="utf-8")
    for tbl in ("Subscription", "CreditLedger"):
        assert f'ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY' in m0008
