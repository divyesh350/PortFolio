"""Owner HQ-only models (no tenant RLS; jarvis_app must not access)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class OwnerDashboardConfig(Base):
    __tablename__ = "OwnerDashboardConfig"

    id: Mapped[str] = mapped_column(String, primary_key=True, default="singleton")
    ownerHqLayoutJson: Mapped[dict[str, Any] | None] = mapped_column(
        "ownerHqLayoutJson", JSONB, nullable=True
    )
    pinnedOpsAppsJson: Mapped[Any] = mapped_column(
        "pinnedOpsAppsJson", JSONB, default=list, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class OwnerOpsSkill(Base):
    __tablename__ = "OwnerOpsSkill"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    vaultPath: Mapped[str] = mapped_column("vaultPath", String, nullable=False)
    defaultModel: Mapped[str] = mapped_column(
        "defaultModel", String, default="auto", nullable=False
    )
    defaultEffort: Mapped[str] = mapped_column(
        "defaultEffort", String, default="medium", nullable=False
    )
    outputKind: Mapped[str] = mapped_column(
        "outputKind", String, default="markdown", nullable=False
    )
    isPinnedToDeck: Mapped[bool] = mapped_column(
        "isPinnedToDeck", Boolean, default=True, nullable=False
    )
    lastRunAt: Mapped[datetime | None] = mapped_column(
        "lastRunAt", DateTime(timezone=True), nullable=True
    )
    lastRunStatus: Mapped[str | None] = mapped_column("lastRunStatus", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class OwnerOpsArtifact(Base):
    __tablename__ = "OwnerOpsArtifact"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    title: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    sourceSlug: Mapped[str | None] = mapped_column("sourceSlug", String, nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    contentText: Mapped[str | None] = mapped_column(Text, nullable=True)
    b2ObjectKey: Mapped[str | None] = mapped_column("b2ObjectKey", String, nullable=True)
    isPinnedApp: Mapped[bool] = mapped_column("isPinnedApp", Boolean, default=False, nullable=False)
    isArchived: Mapped[bool] = mapped_column("isArchived", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
