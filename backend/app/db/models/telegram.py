"""
File: telegram.py
Description: SQLAlchemy ORM models for JARVIS v13 Multi-Tenant Official Telegram Bot.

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


class TelegramLink(Base):
    """Confirmed 1:1 mapping between a tenant workspace and a private Telegram chat."""

    __tablename__ = "TelegramLink"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, unique=True, nullable=False)
    chatId: Mapped[str] = mapped_column("chatId", String, unique=True, nullable=False)
    telegramUserId: Mapped[str] = mapped_column("telegramUserId", String, nullable=False)
    username: Mapped[str] = mapped_column(String, default="", nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    muted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    linkedAt: Mapped[datetime] = mapped_column(
        "linkedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class TelegramLinkCode(Base):
    """Ephemeral 10-minute single-use pairing code (hashed at rest) for two-sided confirmation."""

    __tablename__ = "TelegramLinkCode"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    codeHash: Mapped[str] = mapped_column("codeHash", String, unique=True, nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    userId: Mapped[str] = mapped_column("userId", String, nullable=False)
    sessionId: Mapped[str] = mapped_column("sessionId", String, nullable=False)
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
