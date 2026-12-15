"""
File: settings.py
Description: SQLAlchemy ORM model for AppSettings singleton (single-user).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, utc_now


class AppSettings(Base):
    """Singleton AppSettings table (`AppSettings`)."""

    __tablename__ = "AppSettings"

    id: Mapped[str] = mapped_column(String, primary_key=True, default="singleton")
    assistantName: Mapped[str] = mapped_column(
        "assistantName", String, default="JARVIS", nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
