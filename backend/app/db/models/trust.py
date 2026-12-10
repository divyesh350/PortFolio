"""
File: trust.py
Description: SQLAlchemy ORM models for JARVIS v13 SupportGrant, TenantAccessLog, and UserConsent.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class SupportGrant(Base):
    """Tenant-created, time-bounded (<=24h) consent for Owner HQ diagnostics."""

    __tablename__ = "SupportGrant"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    scope: Mapped[str] = mapped_column(String, default="diagnostics", nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class TenantAccessLog(Base):
    """Tenant-visible mirror of every Owner HQ / support read."""

    __tablename__ = "TenantAccessLog"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    actor: Mapped[str] = mapped_column(String, nullable=False)
    action: Mapped[str] = mapped_column(String, nullable=False)
    grantId: Mapped[str] = mapped_column("grantId", String, default="", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class UserConsent(Base):
    """DPDP Act 2023 consent & policy-version acceptance record per tenant."""

    __tablename__ = "UserConsent"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, unique=True, nullable=False)
    productUpdates: Mapped[bool] = mapped_column("productUpdates", Boolean, default=False)
    marketing: Mapped[bool] = mapped_column(Boolean, default=False)
    tosVersion: Mapped[str] = mapped_column("tosVersion", String, default="1.0")
    privacyVersion: Mapped[str] = mapped_column("privacyVersion", String, default="1.0")
    acceptedAt: Mapped[datetime] = mapped_column(
        "acceptedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
