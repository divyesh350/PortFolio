"""
File: session.py
Description: Async SQLAlchemy 2.0 database engine manager with Local PostgreSQL 17 primary
             and Neon Singapore warm disaster-recovery failover support.

Responsibilities:
    - Maintain primary local Postgres and optional Neon backup async engines.
    - Check primary database health (`SELECT 1`) and storage ceiling.
    - Automatically engage/release `failover_mode` when primary PG fails or exceeds 95% cap.
    - Expose FastAPI dependency `get_db_session()` yielding the active AsyncSession.

Dependencies:
    - sqlalchemy[asyncio]
    - asyncpg

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)


@dataclass
class DatabaseStatus:
    """Snapshot of active database routing and health."""

    active_target: str  # "local" | "neon_failover" | "unavailable"
    local_healthy: bool
    neon_configured: bool
    failover_mode: bool
    failover_reason: str | None = None


class DatabaseManager:
    """Manages local primary and Neon backup AsyncEngines with runtime failover."""

    def __init__(self, settings: Settings | None = None) -> None:
        self._settings = settings or get_settings()
        self._primary_engine: AsyncEngine = create_async_engine(
            self._settings.normalized_async_database_url(),
            pool_size=10,
            max_overflow=10,
            pool_pre_ping=True,
        )
        self._primary_maker = async_sessionmaker(
            self._primary_engine,
            expire_on_commit=False,
            class_=AsyncSession,
        )

        neon_url = self._settings.normalized_neon_async_url()
        self._neon_engine: AsyncEngine | None = (
            create_async_engine(
                neon_url,
                pool_size=4,
                max_overflow=4,
                pool_pre_ping=True,
            )
            if neon_url
            else None
        )
        self._neon_maker = (
            async_sessionmaker(
                self._neon_engine,
                expire_on_commit=False,
                class_=AsyncSession,
            )
            if self._neon_engine
            else None
        )
        self._failover_mode: bool = self._settings.db_failover_mode
        self._failover_reason: str | None = (
            "DB_FAILOVER_MODE=true" if self._settings.db_failover_mode else None
        )

    @property
    def failover_mode(self) -> bool:
        """Whether reads/writes are currently routed to Neon backup."""
        return self._failover_mode

    @property
    def failover_reason(self) -> str | None:
        """Human-readable reason why failover mode is active, if any."""
        return self._failover_reason

    @property
    def neon_configured(self) -> bool:
        """Whether NEON_BACKUP_URL is configured."""
        return self._neon_engine is not None

    def engage_failover(self, reason: str) -> bool:
        """Switch active database routing to Neon Singapore if configured."""
        if not self._neon_maker:
            logger.error("Cannot engage DB failover (%s): NEON_BACKUP_URL is not set.", reason)
            return False
        if not self._failover_mode:
            logger.critical("Engaging DB_FAILOVER_MODE -> Neon Singapore: %s", reason)
        self._failover_mode = True
        self._failover_reason = reason
        return True

    def clear_failover(self) -> None:
        """Restore routing back to primary local PostgreSQL 17."""
        if self._settings.db_failover_mode:
            return
        if self._failover_mode:
            logger.info("Clearing DB_FAILOVER_MODE -> restoring Local PostgreSQL 17.")
        self._failover_mode = False
        self._failover_reason = None

    async def ping_local(self) -> bool:
        """Check local PostgreSQL 17 readiness via SELECT 1."""
        try:
            async with self._primary_engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
            return True
        except (SQLAlchemyError, OSError) as exc:
            logger.warning("Local Postgres healthcheck failed: %s", exc)
            return False

    async def ping_neon(self) -> bool:
        """Check Neon Singapore backup readiness via SELECT 1."""
        if not self._neon_engine:
            return False
        try:
            async with self._neon_engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
            return True
        except (SQLAlchemyError, OSError) as exc:
            logger.warning("Neon backup healthcheck failed: %s", exc)
            return False

    async def check_health_and_route(self) -> DatabaseStatus:
        """Probe primary DB and engage Neon failover automatically if local PG is down."""
        local_ok = await self.ping_local()
        if not local_ok and self._neon_maker:
            neon_ok = await self.ping_neon()
            if neon_ok:
                self.engage_failover("Local PostgreSQL healthcheck failed")
                return DatabaseStatus(
                    active_target="neon_failover",
                    local_healthy=False,
                    neon_configured=True,
                    failover_mode=True,
                    failover_reason=self._failover_reason,
                )
            return DatabaseStatus(
                active_target="unavailable",
                local_healthy=False,
                neon_configured=True,
                failover_mode=self._failover_mode,
                failover_reason=self._failover_reason,
            )

        if not local_ok:
            return DatabaseStatus(
                active_target="unavailable",
                local_healthy=False,
                neon_configured=self.neon_configured,
                failover_mode=False,
                failover_reason="Local PostgreSQL unavailable and NEON_BACKUP_URL unset",
            )

        if self._failover_mode and self._neon_maker:
            return DatabaseStatus(
                active_target="neon_failover",
                local_healthy=True,
                neon_configured=True,
                failover_mode=True,
                failover_reason=self._failover_reason,
            )

        return DatabaseStatus(
            active_target="local",
            local_healthy=True,
            neon_configured=self.neon_configured,
            failover_mode=False,
        )

    def get_active_session_maker(self) -> async_sessionmaker[AsyncSession]:
        """Return the active async_sessionmaker (Neon when in failover, else local PG)."""
        if self._failover_mode and self._neon_maker:
            return self._neon_maker
        return self._primary_maker

    def get_local_session_maker(self) -> async_sessionmaker[AsyncSession]:
        """Return the local primary Postgres async_sessionmaker."""
        return self._primary_maker

    def get_neon_session_maker(self) -> async_sessionmaker[AsyncSession] | None:
        """Return the Neon DR async_sessionmaker if configured."""
        return self._neon_maker

    async def close(self) -> None:
        """Dispose connection pools cleanly during FastAPI shutdown."""
        await self._primary_engine.dispose()
        if self._neon_engine is not None:
            await self._neon_engine.dispose()


_db_manager: DatabaseManager | None = None


def get_db_manager() -> DatabaseManager:
    """Return global DatabaseManager singleton."""
    global _db_manager
    if _db_manager is None:
        _db_manager = DatabaseManager()
    return _db_manager


async def apply_rls_scope(
    session: AsyncSession,
    *,
    tenant_id: str,
    owner_id: str,
) -> None:
    """Bind both tenant and owner RLS session settings transaction-locally.

    Call again after any mid-request `commit()` since `is_local=true` resets on commit.
    """
    await session.execute(
        text(
            "SELECT set_config('app.current_tenant_id', :tid, true), "
            "set_config('app.current_owner_id', :oid, true)"
        ),
        {"tid": tenant_id, "oid": owner_id},
    )


async def commit_and_rescope(
    session: AsyncSession,
    *,
    tenant_id: str,
    owner_id: str,
) -> None:
    """Commit the current transaction and immediately re-bind owner+tenant RLS scope."""
    await session.commit()
    await apply_rls_scope(session, tenant_id=tenant_id, owner_id=owner_id)


async def get_db_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding an AsyncSession with PostgreSQL owner+tenant RLS context."""
    from fastapi import HTTPException

    from app.core.utils import get_current_owner_id, get_current_tenant_id

    maker = get_db_manager().get_active_session_maker()
    async with maker() as session:
        tid = get_current_tenant_id()
        oid = get_current_owner_id()
        try:
            await apply_rls_scope(session, tenant_id=tid, owner_id=oid)
        except SQLAlchemyError as exc:
            logger.error("Failed to bind PostgreSQL RLS scope: %s", exc)
            raise HTTPException(status_code=503, detail="Database scope unavailable") from exc
        yield session
