"""Tests for the <= 1 GB PostgreSQL storage budget watchdog and retention pruner."""

from __future__ import annotations

import math
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.core.storage_guard import (
    DEFAULT_HARD_CAP_BYTES,
    evaluate_storage_status,
    run_retention_prune,
)
from tests.fakes import FakeResult


def test_evaluate_storage_status_thresholds() -> None:
    cap = DEFAULT_HARD_CAP_BYTES

    ok = evaluate_storage_status(int(cap * 0.40), cap)
    assert ok.level == "ok"
    assert ok.should_warn is False
    assert ok.should_prune_aggressive is False
    assert ok.should_engage_failover is False

    warn = evaluate_storage_status(math.ceil(cap * 0.70), cap)
    assert warn.level == "warning"
    assert warn.should_warn is True
    assert warn.should_prune_aggressive is False

    crit = evaluate_storage_status(math.ceil(cap * 0.85), cap)
    assert crit.level == "critical"
    assert crit.should_prune_aggressive is True
    assert crit.should_engage_failover is False

    emerg = evaluate_storage_status(math.ceil(cap * 0.95), cap)
    assert emerg.level == "emergency"
    assert emerg.should_shed_telemetry is True
    assert emerg.should_engage_failover is True


@pytest.mark.asyncio
async def test_run_retention_prune_archives_messages_and_skips_unmigrated_summary(
    tmp_path: Path,
) -> None:
    executed_sql: list[str] = []

    async def fake_execute(stmt: object, params: dict[str, object] | None = None) -> FakeResult:
        sql = str(stmt)
        executed_sql.append(sql)
        if "information_schema.tables" in sql:
            table_name = (params or {}).get("table_name")
            return FakeResult(scalar=(table_name != "LlmUsageDailySummary"))
        if "information_schema.columns" in sql:
            return FakeResult(scalar=True)
        if 'FROM "JarvisMessage"' in sql:
            return FakeResult(
                rows=[
                    SimpleNamespace(
                        id="msg_1",
                        role="user",
                        content="Token sk-secretkeyvalue123456789012345 leaked",
                        createdAt=datetime(2026, 8, 15, 10, 0, tzinfo=UTC),
                    )
                ]
            )
        return FakeResult(rowcount=2)

    session = SimpleNamespace(execute=fake_execute, commit=AsyncMock())
    report = await run_retention_prune(session, aggressive=False, vault_path=str(tmp_path))

    assert report.nulled_resume_bytes == 2
    assert report.nulled_job_proofs == 2
    assert report.purged_superseded_embeddings == 2
    assert report.archived_messages == 1
    assert "LlmUsageDailySummary(not_migrated_yet)" in report.skipped_tables

    archive_file = tmp_path / "99-JARVIS" / "Archives" / "2026-08.md"
    assert archive_file.exists()
    content = archive_file.read_text(encoding="utf-8")
    assert "[REDACTED_API_KEY]" in content
    assert "sk-secretkeyvalue" not in content
