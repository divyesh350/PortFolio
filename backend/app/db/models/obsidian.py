"""
File: obsidian.py
Description: SQLAlchemy ORM model for ObsidianNoteIndex (single-user).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class ObsidianNoteIndex(Base):
    """Tracks SHA-256 hashes & metadata of indexed Markdown files under `/vault`."""

    __tablename__ = "ObsidianNoteIndex"
    __table_args__ = (
        UniqueConstraint(
            "relative_path",
            name="ObsidianNoteIndex_relative_path_key",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    relativePath: Mapped[str] = mapped_column("relative_path", String, nullable=False)
    folder: Mapped[str] = mapped_column(String, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    contentHash: Mapped[str] = mapped_column("content_hash", String, nullable=False)
    frontmatterJson: Mapped[dict[str, Any] | None] = mapped_column(
        "frontmatter_json", JSONB, nullable=True
    )
    tags: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    wikilinks: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    isPublic: Mapped[bool] = mapped_column("is_public", Boolean, default=False, nullable=False)
    chunkCount: Mapped[int] = mapped_column("chunk_count", Integer, default=0, nullable=False)
    lastIndexedAt: Mapped[datetime] = mapped_column(
        "last_indexed_at", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "created_at", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updated_at", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
