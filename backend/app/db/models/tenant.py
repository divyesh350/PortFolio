"""
File: tenant.py
Description: SQLAlchemy ORM model for multi-tenant SaaS accounts (`Tenant`).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class Tenant(Base):
    """Multi-tenant SaaS workspace & subscription state (`Tenant`)."""

    __tablename__ = "Tenant"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    planTier: Mapped[str] = mapped_column("planTier", String, default="starter", nullable=False)
    billingStatus: Mapped[str] = mapped_column(
        "billingStatus", String, default="trialing", nullable=False
    )
    stripeCustomerId: Mapped[str | None] = mapped_column(
        "stripeCustomerId", String, unique=True, nullable=True
    )
    razorpayCustomerId: Mapped[str | None] = mapped_column(
        "razorpayCustomerId", String, unique=True, nullable=True
    )
    aiKeyMode: Mapped[str] = mapped_column("aiKeyMode", String, default="byok", nullable=False)
    browserMinutesUsed: Mapped[int] = mapped_column(
        "browserMinutesUsed", Integer, default=0, nullable=False
    )
    browserMinutesCap: Mapped[int] = mapped_column(
        "browserMinutesCap", Integer, default=0, nullable=False
    )
    onboardingStage: Mapped[int] = mapped_column(
        "onboardingStage", Integer, default=1, nullable=False
    )
    onboardingCompletedAt: Mapped[datetime | None] = mapped_column(
        "onboardingCompletedAt", DateTime(timezone=True), nullable=True
    )
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    dekSalt: Mapped[str | None] = mapped_column("dekSalt", String, nullable=True)
    planOverride: Mapped[str | None] = mapped_column("planOverride", String, nullable=True)
    limitsJson: Mapped[dict[str, Any]] = mapped_column(
        "limitsJson", JSONB, default=dict, nullable=False
    )
    signupSource: Mapped[str] = mapped_column(
        "signupSource", String, default="invite", nullable=False
    )
    region: Mapped[str] = mapped_column(String, default="in", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class Session(Base):
    """Server-side tenant session record for instant revocation (`sid`)."""

    __tablename__ = "Session"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    userId: Mapped[str] = mapped_column("userId", String, nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    role: Mapped[str] = mapped_column(String, default="user", nullable=False)
    uaHash: Mapped[str | None] = mapped_column("uaHash", String, nullable=True)
    ipPrefix: Mapped[str | None] = mapped_column("ipPrefix", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
