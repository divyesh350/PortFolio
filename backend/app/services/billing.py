"""
File: billing.py
Description: Stripe (Global) and Razorpay (India UPI/Cards) checkout, raw-body HMAC
             webhook verification, 7-day Redis idempotency, and tier lifecycle transitions.

Dependencies:
    - httpx
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import hashlib
import hmac
import time
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.tenant import Tenant
from app.services.entitlements import PLAN_CAPS, get_or_create_tenant

WEBHOOK_DEDUPE_TTL_SEC = 60 * 60 * 24 * 7  # 7 days


def billing_webhook_dedupe_key(event_id: str) -> str:
    return f"billing:webhook:evt:{event_id.strip()}"


def verify_stripe_signature(
    raw_body: bytes,
    sig_header: str | None,
    secret: str,
    *,
    tolerance_sec: int = 300,
) -> bool:
    """Verify `Stripe-Signature` (`t=...,v1=...`) against exact raw request body bytes."""
    if not sig_header or not secret:
        return False
    parts: dict[str, str] = {}
    for item in sig_header.split(","):
        if "=" in item:
            k, v = item.strip().split("=", 1)
            parts[k] = v
    ts_str = parts.get("t", "")
    v1 = parts.get("v1", "")
    if not ts_str or not v1:
        return False
    try:
        ts = int(ts_str)
    except ValueError:
        return False
    if tolerance_sec > 0 and abs(int(time.time()) - ts) > tolerance_sec:
        return False

    signed_payload = f"{ts}.".encode() + raw_body
    expected = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)


def verify_razorpay_signature(
    raw_body: bytes,
    sig_header: str | None,
    secret: str,
) -> bool:
    """Verify `X-Razorpay-Signature` HMAC-SHA256 hex digest against exact raw body bytes."""
    if not sig_header or not secret:
        return False
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig_header.strip())


async def _claim_webhook_event(redis_client: Redis | None, event_id: str) -> bool:
    """Return True if this event_id has not yet been processed (7-day NX lock)."""
    if not event_id or redis_client is None:
        return True
    key = billing_webhook_dedupe_key(event_id)
    try:
        acquired = await redis_client.set(key, "1", ex=WEBHOOK_DEDUPE_TTL_SEC, nx=True)
        return bool(acquired)
    except (RedisError, OSError):
        return True


async def apply_billing_event(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    provider: str,
    event_id: str,
    event_type: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Idempotently process Stripe/Razorpay webhook events and update Tenant quotas."""
    if not await _claim_webhook_event(redis_client, event_id):
        return {"ok": True, "deduped": True, "eventId": event_id}

    obj = payload.get("data", {}).get("object", {}) if provider == "stripe" else payload
    if not isinstance(obj, dict):
        obj = {}
    meta = obj.get("metadata") if isinstance(obj.get("metadata"), dict) else {}
    if not meta and isinstance(payload.get("payload"), dict):
        # Razorpay nested payload.subscription.entity / payload.payment.entity
        for sub_key in ("subscription", "payment", "order"):
            ent = payload["payload"].get(sub_key, {}).get("entity", {})
            if isinstance(ent, dict) and ent:
                obj = ent
                if isinstance(ent.get("notes"), dict):
                    meta = ent["notes"]
                break

    tenant_id = str(meta.get("tenantId") or obj.get("tenantId") or "").strip()
    customer_id = str(obj.get("customer") or obj.get("customer_id") or "").strip() or None

    tenant: Tenant | None = None
    if tenant_id:
        tenant = (
            await db.execute(select(Tenant).where(Tenant.id == tenant_id))
        ).scalar_one_or_none()
    if tenant is None and customer_id:
        col = Tenant.stripeCustomerId if provider == "stripe" else Tenant.razorpayCustomerId
        tenant = (await db.execute(select(Tenant).where(col == customer_id))).scalar_one_or_none()
    if tenant is None:
        tenant = await get_or_create_tenant(db, tenant_id or "default")

    if customer_id:
        if provider == "stripe":
            tenant.stripeCustomerId = customer_id
        else:
            tenant.razorpayCustomerId = customer_id

    norm_type = event_type.strip().lower()
    downgrade_events = {
        "customer.subscription.deleted",
        "subscription.halted",
        "subscription.cancelled",
        "subscription.canceled",
    }
    if norm_type in downgrade_events:
        tenant.planTier = "starter"
        tenant.billingStatus = "canceled"
        tenant.browserMinutesCap = 0
        tenant.aiKeyMode = "byok"
        await db.commit()
        return {
            "ok": True,
            "deduped": False,
            "action": "downgraded",
            "tenantId": tenant.id,
            "planTier": tenant.planTier,
        }

    plan_tier = str(meta.get("planTier") or obj.get("planTier") or "").strip().lower()
    if plan_tier == "overflow_9":
        tenant.browserMinutesCap = int(tenant.browserMinutesCap or 0) + 120
        tenant.billingStatus = "active"
        await db.commit()
        return {
            "ok": True,
            "deduped": False,
            "action": "overflow_credited",
            "tenantId": tenant.id,
            "browserMinutesCap": tenant.browserMinutesCap,
        }

    if plan_tier in ("pro", "ultra"):
        caps = PLAN_CAPS[plan_tier]
        tenant.planTier = plan_tier
        tenant.billingStatus = "active"
        tenant.browserMinutesCap = int(caps["browser_minutes_cap"])
        tenant.aiKeyMode = str(caps["ai_key_mode"])
        await db.commit()
        return {
            "ok": True,
            "deduped": False,
            "action": "upgraded",
            "tenantId": tenant.id,
            "planTier": tenant.planTier,
        }

    if norm_type in {"invoice.payment_failed", "payment.failed"}:
        tenant.billingStatus = "past_due"
        await db.commit()

    return {"ok": True, "deduped": False, "action": "ignored", "tenantId": tenant.id}


async def create_checkout_session(
    db: AsyncSession,
    *,
    tenant_id: str,
    provider: str,
    plan_tier: str,
    success_url: str,
    cancel_url: str,
) -> dict[str, Any]:
    """Create a Stripe Checkout Session or Razorpay Order for plan upgrade / overflow."""
    settings = get_settings()
    tenant = await get_or_create_tenant(db, tenant_id)
    tier = plan_tier.strip().lower()
    if tier not in ("pro", "ultra", "overflow_9"):
        raise ValueError("planTier must be one of: pro, ultra, overflow_9")

    if provider == "stripe":
        if not settings.stripe_secret_key:
            raise ValueError("Stripe billing is not configured (STRIPE_SECRET_KEY missing).")
        price_map = {
            "pro": settings.stripe_price_pro,
            "ultra": settings.stripe_price_ultra,
            "overflow_9": settings.stripe_price_overflow,
        }
        price_id = price_map.get(tier, "")
        if not price_id:
            raise ValueError(f"Stripe price ID missing for {tier}.")
        mode = "payment" if tier == "overflow_9" else "subscription"
        form = {
            "mode": mode,
            "success_url": success_url,
            "cancel_url": cancel_url,
            "line_items[0][price]": price_id,
            "line_items[0][quantity]": "1",
            "metadata[tenantId]": tenant.id,
            "metadata[planTier]": tier,
        }
        if tenant.stripeCustomerId:
            form["customer"] = tenant.stripeCustomerId
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://api.stripe.com/v1/checkout/sessions",
                data=form,
                auth=(settings.stripe_secret_key, ""),
            )
            if resp.status_code >= 400:
                raise RuntimeError(
                    f"Stripe checkout failed ({resp.status_code}): {resp.text[:200]}"
                )
            data = resp.json()
            return {
                "provider": "stripe",
                "checkoutUrl": data.get("url"),
                "sessionId": data.get("id"),
            }

    if provider == "razorpay":
        if not settings.razorpay_key_id or not settings.razorpay_key_secret:
            raise ValueError("Razorpay billing is not configured (RAZORPAY_KEY_ID/SECRET missing).")
        amount_paise = 99900 if tier == "pro" else (299900 if tier == "ultra" else 79900)
        body = {
            "amount": amount_paise,
            "currency": "INR",
            "notes": {"tenantId": tenant.id, "planTier": tier},
        }
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://api.razorpay.com/v1/orders",
                json=body,
                auth=(settings.razorpay_key_id, settings.razorpay_key_secret),
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"Razorpay order failed ({resp.status_code}): {resp.text[:200]}")
            data = resp.json()
            return {
                "provider": "razorpay",
                "orderId": data.get("id"),
                "amount": amount_paise,
                "currency": "INR",
                "keyId": settings.razorpay_key_id,
            }

    raise ValueError("provider must be 'stripe' or 'razorpay'")


async def get_saas_founder_metrics(db: AsyncSession) -> dict[str, Any]:
    """Aggregate SaaS MRR, tier breakdown, browser quota, and onboarding funnel metrics."""
    from app.db.models.jarvis import OnboardingDraft

    tenants = (await db.execute(select(Tenant))).scalars().all()
    drafts = (await db.execute(select(OnboardingDraft))).scalars().all()

    tier_counts = {"starter": 0, "pro": 0, "ultra": 0}
    active_paid = 0
    total_browser_mins = 0
    funnel = {
        "stage_1_keys": 0,
        "stage_2_prefs": 0,
        "stage_3_resume": 0,
        "stage_4_jobs": 0,
        "stage_5_life": 0,
        "completed": 0,
    }

    for t in tenants:
        tier = (t.planTier or "starter").lower()
        if tier in tier_counts:
            tier_counts[tier] += 1
        if t.billingStatus == "active" and tier in ("pro", "ultra"):
            active_paid += 1
        total_browser_mins += int(t.browserMinutesUsed or 0)

        stage = int(t.onboardingStage or 1)
        if stage >= 1:
            funnel["stage_1_keys"] += 1
        if stage >= 2:
            funnel["stage_2_prefs"] += 1
        if stage >= 3:
            funnel["stage_3_resume"] += 1
        if stage >= 4:
            funnel["stage_4_jobs"] += 1
        if stage >= 5:
            funnel["stage_5_life"] += 1
        if t.onboardingCompletedAt is not None:
            funnel["completed"] += 1

    voice_copilot_used = sum(
        1
        for d in drafts
        if isinstance(d.lifeSetupJson, dict) and bool(d.lifeSetupJson.get("voiceCopilotUsed"))
    )

    mrr_usd = (tier_counts["pro"] * 19) + (tier_counts["ultra"] * 49)
    mrr_inr = (tier_counts["pro"] * 999) + (tier_counts["ultra"] * 2999)
    total_tenants = len(tenants)
    conversion_pct = round((active_paid / total_tenants) * 100, 1) if total_tenants > 0 else 0.0

    return {
        "totalTenants": total_tenants,
        "activePaidTenants": active_paid,
        "paidConversionPct": conversion_pct,
        "mrrUsd": mrr_usd,
        "mrrInr": mrr_inr,
        "tierBreakdown": tier_counts,
        "totalBrowserMinutesUsed": total_browser_mins,
        "onboardingFunnel": funnel,
        "voiceCopilotUsed": voice_copilot_used,
    }
