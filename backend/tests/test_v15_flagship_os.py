"""JARVIS v15 flagship OS backend guards."""

from __future__ import annotations

import asyncio
from pathlib import Path

from app.router.tier1_fast_read import try_tier1_fast_read
from app.services.ui_command_allowlist import sanitize_ui_command
from tests.fakes import FakeRedis


def test_0012_migration_rls_and_owner_revoke() -> None:
    text = (
        Path(__file__)
        .resolve()
        .parents[1]
        .joinpath("alembic/versions/0012_jarvis_v15_flagship_os.py")
        .read_text(encoding="utf-8")
    )
    assert "FORCE ROW LEVEL SECURITY" in text
    assert "OwnerTerminalSession" in text
    assert "REVOKE ALL ON TABLE" in text


def test_tier1_bails_on_mutation() -> None:
    async def _run() -> None:
        hit = await try_tier1_fast_read(
            tenant_id="default",
            user_text="add a task for tomorrow",
            redis_client=FakeRedis(),
            snapshot={"tasks": {"openCount": 1}, "habits": {"completedToday": 0, "total": 1}},
            tier1_enabled=True,
        )
        assert hit is None

    asyncio.run(_run())


def test_tier1_tasks_from_snapshot_zero_llm() -> None:
    async def _run() -> None:
        snap = {
            "tasks": {"openCount": 2},
            "habits": {"completedToday": 1, "total": 3},
            "finance": {"loan": {"remainingPrincipalPaise": 100000}},
        }
        hit = await try_tier1_fast_read(
            tenant_id="default",
            user_text="what are my tasks today",
            redis_client=FakeRedis(),
            snapshot=snap,
            tier1_enabled=True,
        )
        assert hit is not None
        assert "open tasks" in hit.reply.lower()

    asyncio.run(_run())


def test_ui_command_rejects_external_route() -> None:
    assert (
        sanitize_ui_command(
            {"commandId": "x", "action": "open_route", "route": "https://evil.test"},
        )
        is None
    )


def test_api_token_hash_roundtrip() -> None:
    from app.services.api_token_auth import hash_api_token, mint_api_token

    raw, digest, prefix = mint_api_token()
    assert raw.startswith("jvp_")
    assert hash_api_token(raw) == digest
    assert prefix == raw[:10]
