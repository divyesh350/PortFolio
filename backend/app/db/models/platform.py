"""
File: platform.py
Description: SQLAlchemy ORM models for JARVIS v13 Platform Plane (Owner HQ, Portfolio CMS, Telemetry).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, Date, DateTime, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class PlatformAdmin(Base):
    """Owner HQ administrator identity and WebAuthn credentials."""

    __tablename__ = "PlatformAdmin"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    webauthnCredentialsJson: Mapped[list[dict[str, Any]]] = mapped_column(
        "webauthnCredentialsJson", JSONB, default=list, nullable=False
    )
    telegramChatId: Mapped[str | None] = mapped_column(
        "telegramChatId", String, unique=True, nullable=True
    )
    lastLoginAt: Mapped[datetime | None] = mapped_column(
        "lastLoginAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PlatformSecret(Base):
    """Envelope-encrypted platform secrets (Razorpay, Telegram bot, managed AI pool)."""

    __tablename__ = "PlatformSecret"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    iv: Mapped[str] = mapped_column(Text, nullable=False)
    authTag: Mapped[str] = mapped_column("authTag", Text, nullable=False)
    wrappedDek: Mapped[str] = mapped_column("wrappedDek", Text, nullable=False)
    keyVersion: Mapped[int] = mapped_column("keyVersion", Integer, default=1, nullable=False)
    lastFour: Mapped[str] = mapped_column("lastFour", String, nullable=False)
    updatedBy: Mapped[str] = mapped_column("updatedBy", String, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PlatformSetting(Base):
    """Platform-wide configuration (signups_mode, capacity_caps, spend_breakers)."""

    __tablename__ = "PlatformSetting"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    valueJson: Mapped[dict[str, Any]] = mapped_column(
        "valueJson", JSONB, default=dict, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class FeatureFlag(Base):
    """Instant kill switches and per-tenant feature overrides."""

    __tablename__ = "FeatureFlag"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    tenantOverrideJson: Mapped[dict[str, Any]] = mapped_column(
        "tenantOverrideJson", JSONB, default=dict, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class OwnerAuditLog(Base):
    """Append-only, hash-chained audit trail for all Owner HQ actions."""

    __tablename__ = "OwnerAuditLog"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    actor: Mapped[str] = mapped_column(String, nullable=False)
    action: Mapped[str] = mapped_column(String, nullable=False)
    target: Mapped[str] = mapped_column(String, default="", nullable=False)
    ip: Mapped[str] = mapped_column(String, default="", nullable=False)
    ua: Mapped[str] = mapped_column(String, default="", nullable=False)
    detailsJson: Mapped[dict[str, Any]] = mapped_column(
        "detailsJson", JSONB, default=dict, nullable=False
    )
    prevHash: Mapped[str] = mapped_column("prevHash", String, nullable=False)
    rowHash: Mapped[str] = mapped_column("rowHash", String, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class Invite(Base):
    """Private-beta invite token record."""

    __tablename__ = "Invite"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String, nullable=False)
    tokenHash: Mapped[str] = mapped_column("tokenHash", String, unique=True, nullable=False)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    approvedBy: Mapped[str] = mapped_column("approvedBy", String, default="", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class PortfolioProject(Base):
    """Public portfolio project decoupled from tenant workspaces."""

    __tablename__ = "PortfolioProject"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    stackJson: Mapped[list[str]] = mapped_column("stackJson", JSONB, default=list, nullable=False)
    liveUrl: Mapped[str | None] = mapped_column("liveUrl", String, nullable=True)
    repoUrl: Mapped[str | None] = mapped_column("repoUrl", String, nullable=True)
    featured: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PortfolioExperience(Base):
    """Public portfolio experience decoupled from tenant workspaces."""

    __tablename__ = "PortfolioExperience"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    company: Mapped[str] = mapped_column(String, nullable=False)
    role: Mapped[str] = mapped_column(String, nullable=False)
    period: Mapped[str] = mapped_column(String, nullable=False)
    highlightsJson: Mapped[list[str]] = mapped_column(
        "highlightsJson", JSONB, default=list, nullable=False
    )
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PortfolioSkillGroup(Base):
    """Public portfolio skill group decoupled from tenant workspaces."""

    __tablename__ = "PortfolioSkillGroup"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    itemsJson: Mapped[list[str]] = mapped_column("itemsJson", JSONB, default=list, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class PortfolioResume(Base):
    """Public portfolio resume pointer decoupled from tenant Career OS resumes."""

    __tablename__ = "PortfolioResume"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    version: Mapped[int] = mapped_column(Integer, unique=True, nullable=False)
    b2Key: Mapped[str | None] = mapped_column("b2Key", String, nullable=True)
    fileName: Mapped[str] = mapped_column("fileName", String, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class TenantUsageDaily(Base):
    """Content-free daily usage rollup per tenant for Owner HQ."""

    __tablename__ = "TenantUsageDaily"

    tenantId: Mapped[str] = mapped_column("tenantId", String, primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    byokCalls: Mapped[int] = mapped_column("byokCalls", Integer, default=0, nullable=False)
    managedCalls: Mapped[int] = mapped_column("managedCalls", Integer, default=0, nullable=False)
    tokensIn: Mapped[int] = mapped_column("tokensIn", Integer, default=0, nullable=False)
    tokensOut: Mapped[int] = mapped_column("tokensOut", Integer, default=0, nullable=False)
    browserMinutes: Mapped[int] = mapped_column(
        "browserMinutes", Integer, default=0, nullable=False
    )
    errorCount: Mapped[int] = mapped_column("errorCount", Integer, default=0, nullable=False)


class TenantHealth(Base):
    """Content-free tenant health snapshot for Owner HQ."""

    __tablename__ = "TenantHealth"

    tenantId: Mapped[str] = mapped_column("tenantId", String, primary_key=True)
    lastActiveAt: Mapped[datetime | None] = mapped_column(
        "lastActiveAt", DateTime(timezone=True), nullable=True
    )
    googleLinked: Mapped[bool] = mapped_column("googleLinked", Boolean, default=False)
    telegramLinked: Mapped[bool] = mapped_column("telegramLinked", Boolean, default=False)
    pgRowsCount: Mapped[int] = mapped_column("pgRowsCount", Integer, default=0)
    vectorChunks: Mapped[int] = mapped_column("vectorChunks", Integer, default=0)
    b2Bytes: Mapped[int] = mapped_column("b2Bytes", BigInteger, default=0)
    lastErrorCode: Mapped[str | None] = mapped_column("lastErrorCode", String, nullable=True)
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class TenantCost(Base):
    """Content-free daily COGS rollup per tenant for Owner HQ."""

    __tablename__ = "TenantCost"

    tenantId: Mapped[str] = mapped_column("tenantId", String, primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    managedUsdCents: Mapped[int] = mapped_column("managedUsdCents", Integer, default=0)
    browserUsdCents: Mapped[int] = mapped_column("browserUsdCents", Integer, default=0)
    storageUsdCents: Mapped[int] = mapped_column("storageUsdCents", Integer, default=0)
