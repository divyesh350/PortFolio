"""
File: billing_v13.py
Description: SQLAlchemy ORM models for JARVIS v13 Plan catalog, Subscriptions, and CreditLedger.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class Plan(Base):
    """Owner-managed SaaS plan definition (`starter`, `pro`, `ultra`)."""

    __tablename__ = "Plan"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    key: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PlanVersion(Base):
    """Immutable versioned plan pricing & capability limits (supports grandfathering)."""

    __tablename__ = "PlanVersion"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    planId: Mapped[str] = mapped_column("planId", String, ForeignKey("Plan.id"), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    priceInrPaise: Mapped[int] = mapped_column("priceInrPaise", Integer, default=0, nullable=False)
    priceUsdCents: Mapped[int] = mapped_column("priceUsdCents", Integer, default=0, nullable=False)
    limitsJson: Mapped[dict[str, Any]] = mapped_column(
        "limitsJson", JSONB, default=dict, nullable=False
    )
    gatewayPlanIdsJson: Mapped[dict[str, Any]] = mapped_column(
        "gatewayPlanIdsJson", JSONB, default=dict, nullable=False
    )
    effectiveFrom: Mapped[datetime] = mapped_column(
        "effectiveFrom", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class Subscription(Base):
    """Tenant subscription pointing to a specific immutable PlanVersion."""

    __tablename__ = "Subscription"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, unique=True, nullable=False)
    planVersionId: Mapped[str] = mapped_column(
        "planVersionId", String, ForeignKey("PlanVersion.id"), nullable=False
    )
    gateway: Mapped[str] = mapped_column(String, default="none", nullable=False)
    gatewaySubId: Mapped[str | None] = mapped_column("gatewaySubId", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="trialing", nullable=False)
    periodEnd: Mapped[datetime | None] = mapped_column(
        "periodEnd", DateTime(timezone=True), nullable=True
    )
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class CreditLedger(Base):
    """Append-only managed-credit ledger (grant, reserve, settle, expire, refund)."""

    __tablename__ = "CreditLedger"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    entryType: Mapped[str] = mapped_column("entryType", String, nullable=False)
    amountCredits: Mapped[int] = mapped_column("amountCredits", Integer, nullable=False)
    idempotencyKey: Mapped[str] = mapped_column(
        "idempotencyKey", String, unique=True, nullable=False
    )
    referenceId: Mapped[str] = mapped_column("referenceId", String, default="", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class BillingEvent(Base):
    """Idempotent gateway webhook log (Razorpay / Stripe)."""

    __tablename__ = "BillingEvent"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    providerEventId: Mapped[str] = mapped_column("providerEventId", String, nullable=False)
    payloadHash: Mapped[str] = mapped_column("payloadHash", String, nullable=False)
    processedAt: Mapped[datetime | None] = mapped_column(
        "processedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
