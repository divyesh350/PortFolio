"""SQLAlchemy models for JARVIS v15 flagship OS."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class JarvisApiToken(Base):
    __tablename__ = "JarvisApiToken"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String, nullable=False)
    tokenPrefix: Mapped[str] = mapped_column("tokenPrefix", String, nullable=False)
    tokenHash: Mapped[str] = mapped_column("tokenHash", String, unique=True, nullable=False)
    scopesJson: Mapped[Any] = mapped_column("scopesJson", JSONB, default=list, nullable=False)
    lastUsedAt: Mapped[datetime | None] = mapped_column(
        "lastUsedAt", DateTime(timezone=True), nullable=True
    )
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class WikiSourceSync(Base):
    __tablename__ = "WikiSourceSync"
    __table_args__ = (
        UniqueConstraint(
            "tenantId", "rawVaultPath", name="WikiSourceSync_tenantId_rawVaultPath_key"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    rawVaultPath: Mapped[str] = mapped_column("rawVaultPath", String, nullable=False)
    contentSha256: Mapped[str] = mapped_column("contentSha256", String, nullable=False)
    targetWikiPath: Mapped[str | None] = mapped_column("targetWikiPath", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    lastError: Mapped[str | None] = mapped_column("lastError", Text, nullable=True)
    compiledAt: Mapped[datetime | None] = mapped_column(
        "compiledAt", DateTime(timezone=True), nullable=True
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class LiveVoiceSession(Base):
    __tablename__ = "LiveVoiceSession"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String, nullable=False)
    ttsEngine: Mapped[str] = mapped_column("ttsEngine", String, nullable=False)
    activeDurationSec: Mapped[int] = mapped_column(
        "activeDurationSec", Integer, default=0, nullable=False
    )
    standbyDurationSec: Mapped[int] = mapped_column(
        "standbyDurationSec", Integer, default=0, nullable=False
    )
    inputAudioTokens: Mapped[int] = mapped_column(
        "inputAudioTokens", Integer, default=0, nullable=False
    )
    outputAudioTokens: Mapped[int] = mapped_column(
        "outputAudioTokens", Integer, default=0, nullable=False
    )
    estimatedCostMicros: Mapped[int] = mapped_column(
        "estimatedCostMicros", Integer, default=0, nullable=False
    )
    uiCommandsCount: Mapped[int] = mapped_column(
        "uiCommandsCount", Integer, default=0, nullable=False
    )
    toolDelegations: Mapped[int] = mapped_column(
        "toolDelegations", Integer, default=0, nullable=False
    )
    startedAt: Mapped[datetime] = mapped_column(
        "startedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    endedAt: Mapped[datetime | None] = mapped_column(
        "endedAt", DateTime(timezone=True), nullable=True
    )


class OwnerTerminalSession(Base):
    __tablename__ = "OwnerTerminalSession"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tmuxName: Mapped[str] = mapped_column("tmuxName", String, unique=True, nullable=False)
    preset: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    lastActivityAt: Mapped[datetime] = mapped_column(
        "lastActivityAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    closedAt: Mapped[datetime | None] = mapped_column(
        "closedAt", DateTime(timezone=True), nullable=True
    )
