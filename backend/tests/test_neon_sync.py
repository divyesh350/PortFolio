"""Tests for Backblaze B2 retention, Neon DR table exclusions, and DB failover."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.core.config import Settings
from app.db.neon_sync import (
    CORE_SYNC_TABLES,
    EXCLUDED_FROM_NEON_MIRROR,
    NULLED_BINARY_COLUMNS,
    build_b2_backup_key,
    select_backup_keys_to_delete,
)
from app.db.session import DatabaseManager


def test_build_b2_backup_key_uses_ist_date() -> None:
    # 2026-12-06 20:00 UTC == 2026-12-07 01:30 IST
    dt = datetime(2026, 12, 6, 20, 0, tzinfo=UTC)
    assert build_b2_backup_key(dt) == "db-backups/jarvis-2026-12-07.dump.zst"


def test_select_backup_keys_to_delete_preserves_14_daily_and_4_weekly() -> None:
    # Generate 45 consecutive daily keys ending Sunday 2026-12-06
    keys = [
        f"db-backups/jarvis-2026-{dt.strftime('%m-%d')}.dump.zst"
        for dt in [
            datetime.fromordinal(datetime(2026, 12, 6).toordinal() - offset) for offset in range(45)
        ]
    ]
    to_delete = set(select_backup_keys_to_delete(keys))
    preserved = [k for k in keys if k not in to_delete]

    assert len(preserved) == 18  # 14 daily + 4 older Sundays
    assert keys[0] in preserved
    assert keys[13] in preserved
    assert len(to_delete) == 27


def test_neon_core_and_excluded_tables_are_disjoint() -> None:
    assert set(CORE_SYNC_TABLES).isdisjoint(EXCLUDED_FROM_NEON_MIRROR)
    assert "fileBytes" in NULLED_BINARY_COLUMNS["ResumeDocument"]
    assert "proofScreenshotBase64" in NULLED_BINARY_COLUMNS["JobApplication"]


@pytest.mark.asyncio
async def test_database_manager_engages_neon_failover_when_local_down() -> None:
    settings = Settings(
        DATABASE_URL="postgresql+asyncpg://jarvis:jarvis@localhost:5999/jarvis",
        NEON_BACKUP_URL="postgresql://user:pass@ep-demo.ap-southeast-1.aws.neon.tech/neondb",
    )
    mgr = DatabaseManager(settings)
    mgr.ping_local = lambda: _const_bool(False)  # type: ignore[method-assign]
    mgr.ping_neon = lambda: _const_bool(True)  # type: ignore[method-assign]

    status = await mgr.check_health_and_route()
    assert status.active_target == "neon_failover"
    assert status.failover_mode is True
    assert mgr.get_active_session_maker() is mgr.get_neon_session_maker()
    await mgr.close()


async def _const_bool(value: bool) -> bool:
    return value
