"""
File: cms.py
Description: SQLAlchemy ORM models for AdminUser, Portfolio CMS (Project, SkillGroup,
             SkillMarqueeRow, Experience), and ResumeDocument with exact Prisma schema parity.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class AdminUser(Base):
    """Administrator account table (`AdminUser`)."""

    __tablename__ = "AdminUser"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    email: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    passwordHash: Mapped[str] = mapped_column("passwordHash", String, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class Project(Base):
    """Portfolio Project table (`Project`)."""

    __tablename__ = "Project"
    __table_args__ = (Index("Project_isPublished_sortOrder_idx", "isPublished", "sortOrder"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    externalKey: Mapped[str | None] = mapped_column(
        "externalKey", String, unique=True, nullable=True
    )
    contentHash: Mapped[str | None] = mapped_column("contentHash", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    techStack: Mapped[list[str]] = mapped_column("techStack", ARRAY(String), nullable=False)
    liveUrl: Mapped[str | None] = mapped_column("liveUrl", String, nullable=True)
    repoUrl: Mapped[str | None] = mapped_column("repoUrl", String, nullable=True)
    isFeatured: Mapped[bool] = mapped_column("isFeatured", Boolean, default=True, nullable=False)
    isPublished: Mapped[bool] = mapped_column("isPublished", Boolean, default=True, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SkillGroup(Base):
    """Portfolio SkillGroup table (`SkillGroup`)."""

    __tablename__ = "SkillGroup"
    __table_args__ = (Index("SkillGroup_isPublished_sortOrder_idx", "isPublished", "sortOrder"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    title: Mapped[str] = mapped_column(String, nullable=False)
    items: Mapped[list[str]] = mapped_column(ARRAY(String), nullable=False)
    isPublished: Mapped[bool] = mapped_column("isPublished", Boolean, default=True, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SkillMarqueeRow(Base):
    """Portfolio SkillMarqueeRow table (`SkillMarqueeRow`)."""

    __tablename__ = "SkillMarqueeRow"
    __table_args__ = (
        Index("SkillMarqueeRow_isPublished_sortOrder_idx", "isPublished", "sortOrder"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    direction: Mapped[str] = mapped_column(String, nullable=False)
    shiftPercent: Mapped[int] = mapped_column("shiftPercent", Integer, default=16, nullable=False)
    items: Mapped[Any] = mapped_column(JSONB, nullable=False)
    isPublished: Mapped[bool] = mapped_column("isPublished", Boolean, default=True, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class Experience(Base):
    """Portfolio Experience table (`Experience`)."""

    __tablename__ = "Experience"
    __table_args__ = (Index("Experience_isPublished_sortOrder_idx", "isPublished", "sortOrder"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    externalKey: Mapped[str | None] = mapped_column(
        "externalKey", String, unique=True, nullable=True
    )
    highlightsHash: Mapped[str | None] = mapped_column("highlightsHash", String, nullable=True)
    role: Mapped[str] = mapped_column(String, nullable=False)
    company: Mapped[str] = mapped_column(String, nullable=False)
    companyUrl: Mapped[str | None] = mapped_column("companyUrl", String, nullable=True)
    location: Mapped[str] = mapped_column(String, nullable=False)
    employmentType: Mapped[str | None] = mapped_column("employmentType", String, nullable=True)
    period: Mapped[str] = mapped_column(String, nullable=False)
    isCurrent: Mapped[bool] = mapped_column("isCurrent", Boolean, default=False, nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    highlights: Mapped[list[str]] = mapped_column(ARRAY(String), nullable=False)
    techStack: Mapped[list[str]] = mapped_column("techStack", ARRAY(String), nullable=False)
    isPublished: Mapped[bool] = mapped_column("isPublished", Boolean, default=True, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class ResumeDocument(Base):
    """Versioned ResumeDocument table (`ResumeDocument`). Binary bytes live in B2."""

    __tablename__ = "ResumeDocument"
    __table_args__ = (
        Index("ResumeDocument_isActive_idx", "isActive"),
        UniqueConstraint("tenantId", "version", name="ResumeDocument_tenantId_version_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    fileName: Mapped[str] = mapped_column("fileName", String, nullable=False)
    mimeType: Mapped[str] = mapped_column(
        "mimeType", String, default="application/pdf", nullable=False
    )
    fileSize: Mapped[int] = mapped_column("fileSize", Integer, nullable=False)
    fileBytes: Mapped[bytes | None] = mapped_column("fileBytes", LargeBinary, nullable=True)
    b2ObjectKey: Mapped[str | None] = mapped_column(
        "b2ObjectKey", String, unique=True, nullable=True
    )
    parsedJson: Mapped[dict[str, Any]] = mapped_column("parsedJson", JSONB, nullable=False)
    summaryText: Mapped[str] = mapped_column("summaryText", Text, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
