"""
File: platform.py
Description: SQLAlchemy ORM models mapping existing unmapped platform/channel tables
             (`Tenant`, `TelegramLink`, `TelegramLinkCode`, `LlmUsageDailySummary`)
             plus the new `TelegramUpdateReceipt` webhook deduplication table.

Responsibilities:
    - Map existing PostgreSQL tables created by Alembic 0001, 0005, 0006, and 0007
      without duplicating them.
    - Track account-scoped Telegram link lifecycle, bot binding, and roundtrip proof.
    - Deduplicate Telegram webhook updates strictly by `(botId, updateId)`.

Dependencies:
    - sqlalchemy

Used by:
    - app.db.models.__init__
    - app.api.telegram (W6)
    - app.services.usage_telemetry (PR1/PR7)

Author: Divyesh
Created: 2026-12-21
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class Tenant(Base):
    """Existing platform `Tenant` table (created by 0005, extended by 0006)."""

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


class TelegramLink(Base):
    """Account-scoped private Telegram link (extends 0007 `TelegramLink`)."""

    __tablename__ = "TelegramLink"
    __table_args__ = (
        Index("TelegramLink_tenantId_idx", "tenantId"),
        Index("TelegramLink_chatId_idx", "chatId"),
        Index(
            "TelegramLink_tenant_owner_active_key",
            "tenantId",
            "ownerId",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL '
                'AND "revokedAt" IS NULL AND "quarantineReason" IS NULL'
            ),
        ),
        Index(
            "TelegramLink_botId_chatId_active_key",
            "botId",
            "chatId",
            unique=True,
            postgresql_where=text('"botId" IS NOT NULL AND "revokedAt" IS NULL'),
        ),
        Index(
            "TelegramLink_chatId_nobot_active_key",
            "chatId",
            unique=True,
            postgresql_where=text('"botId" IS NULL AND "revokedAt" IS NULL'),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    botId: Mapped[str | None] = mapped_column("botId", String, nullable=True)
    botUsername: Mapped[str | None] = mapped_column("botUsername", String, nullable=True)
    chatId: Mapped[str] = mapped_column("chatId", String, nullable=False)
    telegramUserId: Mapped[str] = mapped_column("telegramUserId", String, nullable=False)
    username: Mapped[str] = mapped_column(String, default="", nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    muted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    verifiedAt: Mapped[datetime | None] = mapped_column(
        "verifiedAt", DateTime(timezone=True), nullable=True
    )
    lastTestPromptId: Mapped[str | None] = mapped_column("lastTestPromptId", String, nullable=True)
    lastFailureCode: Mapped[str | None] = mapped_column("lastFailureCode", String, nullable=True)
    lastFailureAt: Mapped[datetime | None] = mapped_column(
        "lastFailureAt", DateTime(timezone=True), nullable=True
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    linkedAt: Mapped[datetime] = mapped_column(
        "linkedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class TelegramLinkCode(Base):
    """Short-lived single-use Telegram linking/roundtrip challenge (extends 0007)."""

    __tablename__ = "TelegramLinkCode"
    __table_args__ = (
        Index("TelegramLinkCode_tenantId_idx", "tenantId"),
        Index(
            "TelegramLinkCode_tenant_owner_purpose_idx",
            "tenantId",
            "ownerId",
            "purpose",
            "expiresAt",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    codeHash: Mapped[str] = mapped_column("codeHash", String, unique=True, nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    botId: Mapped[str | None] = mapped_column("botId", String, nullable=True)
    userId: Mapped[str] = mapped_column("userId", String, nullable=False)
    sessionId: Mapped[str] = mapped_column("sessionId", String, nullable=False)
    purpose: Mapped[str] = mapped_column(String, default="link", nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    claimedChatId: Mapped[str | None] = mapped_column("claimedChatId", String, nullable=True)
    claimedUserId: Mapped[str | None] = mapped_column("claimedUserId", String, nullable=True)
    claimedUsername: Mapped[str | None] = mapped_column("claimedUsername", String, nullable=True)
    claimedDisplayName: Mapped[str | None] = mapped_column(
        "claimedDisplayName", String, nullable=True
    )
    consumedAt: Mapped[datetime | None] = mapped_column(
        "consumedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class TelegramUpdateReceipt(Base):
    """Webhook deduplication receipt keyed by `(botId, updateId)`."""

    __tablename__ = "TelegramUpdateReceipt"
    __table_args__ = (
        UniqueConstraint("botId", "updateId", name="TelegramUpdateReceipt_botId_updateId_key"),
        Index(
            "TelegramUpdateReceipt_tenant_owner_processed_idx", "tenantId", "ownerId", "processedAt"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    botId: Mapped[str] = mapped_column("botId", String, nullable=False)
    updateId: Mapped[int] = mapped_column("updateId", BigInteger, nullable=False)
    chatId: Mapped[str | None] = mapped_column("chatId", String, nullable=True)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    processedAt: Mapped[datetime] = mapped_column(
        "processedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class LlmUsageDailySummary(Base):
    """Daily LLM usage rollup (maps 0001/0005 `LlmUsageDailySummary`, adds owner scope)."""

    __tablename__ = "LlmUsageDailySummary"
    __table_args__ = (
        Index(
            "LlmUsageDailySummary_scope_date_provider_model_surface_key",
            "tenantId",
            "ownerId",
            "date_ist",
            "provider",
            "model",
            "surface",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL'
            ),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    dateIst: Mapped[str] = mapped_column("date_ist", Text, nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    model: Mapped[str] = mapped_column(String, nullable=False)
    surface: Mapped[str] = mapped_column(String, nullable=False)
    requestCount: Mapped[int] = mapped_column("request_count", Integer, default=0, nullable=False)
    inputTokens: Mapped[int] = mapped_column("input_tokens", Integer, default=0, nullable=False)
    outputTokens: Mapped[int] = mapped_column("output_tokens", Integer, default=0, nullable=False)
    errorCount: Mapped[int] = mapped_column("error_count", Integer, default=0, nullable=False)
    avgLatencyMs: Mapped[int] = mapped_column("avg_latency_ms", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "created_at", DateTime(timezone=True), default=utc_now, nullable=False
    )
