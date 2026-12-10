"""
File: billing.py
Description: FastAPI endpoints for SaaS subscription status, Stripe/Razorpay checkout,
             and raw-body HMAC-verified webhook ingestion.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis
from app.db.session import get_db_session
from app.services.billing import (
    apply_billing_event,
    create_checkout_session,
    get_saas_founder_metrics,
    verify_razorpay_signature,
    verify_stripe_signature,
)
from app.services.entitlements import get_or_create_tenant

router = APIRouter(tags=["billing"])


class CheckoutRequest(BaseModel):
    provider: Literal["stripe", "razorpay"] = "stripe"
    planTier: Literal["pro", "ultra", "overflow_9"]
    successUrl: str = "/admin/settings?billing=success"
    cancelUrl: str = "/admin/settings?billing=canceled"


@router.get("/api/billing/status")
async def get_billing_status(
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return current tenant plan tier, billing status, and browser minute quota."""
    tenant = await get_or_create_tenant(db, admin.tenant_id)
    return {
        "tenantId": tenant.id,
        "slug": tenant.slug,
        "planTier": tenant.planTier,
        "billingStatus": tenant.billingStatus,
        "aiKeyMode": tenant.aiKeyMode,
        "browserMinutesUsed": tenant.browserMinutesUsed,
        "browserMinutesCap": tenant.browserMinutesCap,
        "saasMode": get_settings().saas_mode,
    }


@router.post("/api/billing/checkout")
async def post_billing_checkout(
    payload: CheckoutRequest,
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create a Stripe Checkout Session or Razorpay Order for the active tenant."""
    try:
        return await create_checkout_session(
            db,
            tenant_id=admin.tenant_id,
            provider=payload.provider,
            plan_tier=payload.planTier,
            success_url=payload.successUrl,
            cancel_url=payload.cancelUrl,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/api/billing/webhook")
async def post_billing_webhook(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Verify raw-body HMAC signature from Stripe or Razorpay and apply quota transitions."""
    raw_body = await request.body()
    settings = get_settings()
    stripe_sig = request.headers.get("stripe-signature")
    razorpay_sig = request.headers.get("x-razorpay-signature")

    if stripe_sig is not None:
        if not verify_stripe_signature(raw_body, stripe_sig, settings.stripe_webhook_secret):
            raise HTTPException(status_code=401, detail="Invalid Stripe signature")
        provider = "stripe"
    elif razorpay_sig is not None:
        if not verify_razorpay_signature(raw_body, razorpay_sig, settings.razorpay_webhook_secret):
            raise HTTPException(status_code=401, detail="Invalid Razorpay signature")
        provider = "razorpay"
    else:
        raise HTTPException(status_code=401, detail="Missing webhook signature header")

    try:
        parsed = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid webhook JSON") from exc

    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="Invalid webhook payload")

    event_id = str(
        parsed.get("id")
        or request.headers.get("x-razorpay-event-id")
        or f"{provider}:{hash(raw_body)}"
    )
    event_type = str(parsed.get("type") or parsed.get("event") or "")
    return await apply_billing_event(
        db,
        get_redis(request),
        provider=provider,
        event_id=event_id,
        event_type=event_type,
        payload=parsed,
    )


@router.get("/api/admin/saas-metrics")
async def get_admin_saas_metrics(
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return founder SaaS MRR, tier breakdown, and onboarding funnel analytics."""
    return await get_saas_founder_metrics(db)
