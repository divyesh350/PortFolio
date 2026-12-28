"""
File: base.py
Description: SQLAlchemy 2.0 DeclarativeBase, CUID-style ID generator, and pgvector TypeDecorator.

Responsibilities:
    - Provide shared `Base` for all JARVIS ORM models.
    - Provide `new_id()` compatible with Prisma CUID string primary keys.
    - Provide `VectorType(768)` mapping cleanly to PostgreSQL `vector(768)`.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import secrets
import time
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.types import UserDefinedType


def new_id() -> str:
    """Generate a compact collision-resistant ID compatible with Prisma String @id."""
    ts = int(time.time() * 1000)
    rand = secrets.token_hex(8)
    return f"c{ts:x}{rand}"


def utc_now() -> datetime:
    """Return timezone-aware UTC timestamp."""
    return datetime.now(UTC)


def current_tenant_id() -> str:
    """Return active tenant scope (defaults to 'default') for ORM inserts."""
    from app.core.utils import get_current_tenant_id

    return get_current_tenant_id()


def current_owner_id() -> str:
    """Return active owner scope (defaults to 'default') for ORM inserts."""
    from app.core.utils import get_current_owner_id

    return get_current_owner_id()


class Base(DeclarativeBase):
    """Shared declarative base for JARVIS v11 SQLAlchemy ORM models."""


class VectorType(UserDefinedType[list[float]]):
    """Minimal PostgreSQL pgvector column type (`vector(dims)`)."""

    cache_ok = True

    def __init__(self, dimensions: int = 768) -> None:
        self.dimensions = dimensions

    def get_col_spec(self, **kw: Any) -> str:
        return f"vector({self.dimensions})"

    def bind_processor(self, dialect: Any) -> Any:
        def process(value: list[float] | str | None) -> str | None:
            if value is None:
                return None
            if isinstance(value, str):
                return value
            return "[" + ",".join(f"{float(v):.8f}" for v in value) + "]"

        return process

    def result_processor(self, dialect: Any, coltype: Any) -> Any:
        def process(value: Any) -> list[float] | None:
            if value is None:
                return None
            if isinstance(value, list):
                return [float(v) for v in value]
            if isinstance(value, str):
                stripped = value.strip().strip("[]")
                if not stripped:
                    return []
                return [float(x) for x in stripped.split(",")]
            return list(value)

        return process
