"""M4 tests: Multi-tenant isolation, HKDF envelope encryption, entitlements, billing & SSRF."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any

import pytest
from cryptography.exceptions import InvalidTag

from tests.fakes import TEST_SECRET, FakeRedis, FakeResult


def test_hkdf_per_tenant_encryption_isolation() -> None:
    from app.core.security import decrypt_secret, encrypt_secret

    enc_a = encrypt_secret(
        "AIzaSyTenantASecretKey123", secret_override=TEST_SECRET, tenant_id="t_a"
    )
    assert (
        decrypt_secret(
            enc_a.ciphertext,
            enc_a.iv,
            enc_a.auth_tag,
            secret_override=TEST_SECRET,
            tenant_id="t_a",
        )
        == "AIzaSyTenantASecretKey123"
    )
    with pytest.raises(InvalidTag):
        decrypt_secret(
            enc_a.ciphertext,
            enc_a.iv,
            enc_a.auth_tag,
            secret_override=TEST_SECRET,
            tenant_id="t_b",
        )


def test_namespace_scoping_and_reserved_slugs(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.utils import tenant_redis_key
    from app.obsidian.vault_service import resolve_tenant_vault_root
    from app.services.b2_storage import tenant_b2_key
    from app.services.entitlements import RESERVED_TENANT_SLUGS, is_valid_tenant_slug

    assert tenant_redis_key("tenant_1", "jarvis:state:v1") == "t:tenant_1:jarvis:state:v1"
    assert str(resolve_tenant_vault_root("/vault", "tenant_1")).endswith("/vault/tenants/tenant_1")
    assert (
        tenant_b2_key("resumes/v1/cv.pdf", tenant_id="tenant_1")
        == "tenants/tenant_1/resumes/v1/cv.pdf"
    )

    for reserved in RESERVED_TENANT_SLUGS:
        assert is_valid_tenant_slug(reserved) is False
    assert is_valid_tenant_slug("divyesh-dev") is True


@pytest.mark.asyncio
async def test_starter_blocks_docker_browser_and_pro_allows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core.config import get_settings
    from app.db.models.tenant import Tenant
    from app.services.entitlements import check_tenant_entitlement

    monkeypatch.setenv("SAAS_MODE", "true")
    get_settings.cache_clear()

    tenants = {
        "t_starter": Tenant(
            id="t_starter", slug="starter-u", planTier="starter", browserMinutesCap=0
        ),
        "t_pro": Tenant(
            id="t_pro",
            slug="pro-u",
            planTier="pro",
            browserMinutesUsed=750,
            browserMinutesCap=900,
        ),
    }

    class EntDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            compiled = stmt.compile()  # type: ignore[attr-defined]
            for v in compiled.params.values():
                if isinstance(v, str) and v in tenants:
                    return FakeResult(scalar=tenants[v])
            return FakeResult(scalar=None)

        def add(self, obj: object) -> None:
            return None

        async def flush(self) -> None:
            return None

    db: Any = EntDb()
    dec_starter = await check_tenant_entitlement(db, "t_starter", "docker_browser")
    assert dec_starter.allowed is False
    assert dec_starter.code == "UPGRADE_REQUIRED"

    dec_pro = await check_tenant_entitlement(db, "t_pro", "docker_browser")
    assert dec_pro.allowed is True
    assert dec_pro.warning_pct == 80
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_billing_webhook_hmac_dedupe_upgrade_and_downgrade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.db.models.tenant import Tenant
    from app.services.billing import (
        apply_billing_event,
        verify_razorpay_signature,
        verify_stripe_signature,
    )

    secret = "whsec_test_secret_1234567890"
    raw = json.dumps(
        {
            "id": "evt_stripe_1",
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "customer": "cus_123",
                    "metadata": {"tenantId": "t_1", "planTier": "pro"},
                }
            },
        }
    ).encode("utf-8")
    ts = int(time.time())
    sig = hmac.new(secret.encode(), f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
    assert verify_stripe_signature(raw, f"t={ts},v1={sig}", secret) is True
    assert verify_stripe_signature(raw, f"t={ts},v1=deadbeef", secret) is False

    rzp_sig = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    assert verify_razorpay_signature(raw, rzp_sig, secret) is True
    assert verify_razorpay_signature(raw, "bad", secret) is False

    tenant = Tenant(
        id="t_1", slug="t-1", planTier="starter", billingStatus="trialing", browserMinutesCap=0
    )

    class BillingDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            return FakeResult(scalar=tenant)

        def add(self, obj: object) -> None:
            return None

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

    db: Any = BillingDb()
    redis = FakeRedis()

    # 1. Upgrade to Pro
    res1 = await apply_billing_event(
        db,
        redis,  # type: ignore[arg-type]
        provider="stripe",
        event_id="evt_stripe_1",
        event_type="checkout.session.completed",
        payload=json.loads(raw.decode()),
    )
    assert res1["deduped"] is False
    assert tenant.planTier == "pro"
    assert tenant.browserMinutesCap == 900

    # 2. Duplicate event ID is deduped (does not re-run)
    res_dup = await apply_billing_event(
        db,
        redis,  # type: ignore[arg-type]
        provider="stripe",
        event_id="evt_stripe_1",
        event_type="checkout.session.completed",
        payload=json.loads(raw.decode()),
    )
    assert res_dup["deduped"] is True

    # 3. Subscription deleted downgrades back to starter with 0 browserMinutesCap
    res_down = await apply_billing_event(
        db,
        redis,  # type: ignore[arg-type]
        provider="stripe",
        event_id="evt_stripe_del_1",
        event_type="customer.subscription.deleted",
        payload={"data": {"object": {"customer": "cus_123", "metadata": {"tenantId": "t_1"}}}},
    )
    assert res_down["action"] == "downgraded"
    assert tenant.planTier == "starter"
    assert tenant.browserMinutesCap == 0
    assert tenant.billingStatus == "canceled"


@pytest.mark.asyncio
async def test_ssrf_blocks_internal_docker_and_metadata_ips() -> None:
    from app.browser.session_manager import validate_safe_target_url_async

    for bad in (
        "http://api:8000/health",
        "http://postgres:5432",
        "http://redis:6379",
        "http://169.254.169.254/latest/meta-data",
        "http://127.0.0.1:3000",
    ):
        with pytest.raises(ValueError):
            await validate_safe_target_url_async(bad)

    assert (
        await validate_safe_target_url_async("https://example.com/jobs")
        == "https://example.com/jobs"
    )
