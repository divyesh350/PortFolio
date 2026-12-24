"""Map Life OS SQL write failures to JSON HTTP errors."""

from __future__ import annotations

from typing import NoReturn

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession


def _sqlstate(exc: SQLAlchemyError) -> str | None:
    orig = getattr(exc, "orig", None)
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return str(code) if code else None


def raise_life_os_write_error(exc: SQLAlchemyError, *, action: str) -> NoReturn:
    """Map SQLSTATE to HTTPException JSON. Never leak the raw DB message."""
    code = _sqlstate(exc)
    message = str(getattr(exc, "orig", None) or exc).lower()
    if code in ("42703", "42P01"):
        raise HTTPException(
            status_code=503,
            detail="Life OS schema is out of date. Check database migrations.",
        ) from exc
    if code in ("23503", "23514", "23502", "22007", "22008"):
        raise HTTPException(
            status_code=422,
            detail="Check the Life OS fields and linked records.",
        ) from exc
    if code == "42501" or "row-level security" in message or "row level security" in message:
        raise HTTPException(
            status_code=503,
            detail="Life OS write was rejected by account isolation",
        ) from exc
    raise HTTPException(status_code=503, detail=f"{action} could not be saved") from exc


async def commit_life_os_write(db: AsyncSession, *, action: str) -> None:
    """Commit a Life OS write and map SQLAlchemy failures to JSON errors."""
    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise_life_os_write_error(exc, action=action)
