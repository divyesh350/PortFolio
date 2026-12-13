"""
File: test_v13_phase2_telegram_mt.py
Description: Verify JARVIS v13 Phase 2 multi-tenant Telegram pairing, callbacks, rate limits,
             and webhook secret/private-chat enforcement.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import create_app
from app.services.telegram_mt import (
    CROCKFORD_ALPHABET,
    _is_chat_locked_out,
    _record_bad_pairing_attempt,
    encode_callback_data,
    generate_pairing_code,
    hash_pairing_code,
    parse_callback_data,
    verify_telegram_secret_header,
)
from tests.fakes import FakeRedis


def test_pairing_code_format_and_hashing() -> None:
    """Generated pairing codes must be 10-char Crockford-base32 and hashed with pepper."""
    code = generate_pairing_code()
    assert len(code) == 10
    assert all(ch in CROCKFORD_ALPHABET for ch in code)

    h1 = hash_pairing_code(code, pepper="test-pepper")
    h2 = hash_pairing_code(code.lower(), pepper="test-pepper")
    assert h1 == h2
    assert code not in h1


def test_callback_data_encoding_and_64_byte_guard() -> None:
    """Callback payloads must encode as a:{kind}:{shortid} and enforce <= 64 bytes."""
    encoded = encode_callback_data("approve", "prop_123")
    assert encoded == "a:approve:prop_123"
    assert parse_callback_data(encoded) == ("approve", "prop_123")
    assert parse_callback_data("invalid") is None

    with pytest.raises(ValueError):
        encode_callback_data("approve", "x" * 60)


@pytest.mark.asyncio
async def test_bad_pairing_attempts_trigger_lockout() -> None:
    """Five invalid pairing attempts from a chat_id must trigger a lockout."""
    redis = FakeRedis()
    chat_id = "chat_999"
    for _ in range(4):
        await _record_bad_pairing_attempt(redis, chat_id)  # type: ignore[arg-type]
        assert await _is_chat_locked_out(redis, chat_id) is False  # type: ignore[arg-type]

    await _record_bad_pairing_attempt(redis, chat_id)  # type: ignore[arg-type]
    assert await _is_chat_locked_out(redis, chat_id) is True  # type: ignore[arg-type]


class _WebhookFakeSession:
    """Minimal async session stub — webhook tests must not open a real database."""

    async def execute(self, *_args: object, **_kwargs: object) -> None:
        return None


def test_telegram_webhook_secret_and_private_chat_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """Webhook must reject invalid secret tokens and ignore non-private chats."""
    assert verify_telegram_secret_header("secret-123", "secret-123") is True
    assert verify_telegram_secret_header("wrong", "secret-123") is False
    assert verify_telegram_secret_header("", "secret-123") is False

    monkeypatch.setenv("PLATFORM_TELEGRAM_WEBHOOK_SECRET", "tg-sec-valid")

    async def _webhook_secret_from_env(_db: object) -> str:
        return "tg-sec-valid"

    monkeypatch.setattr(
        "app.api.telegram_mt._resolve_platform_webhook_secret",
        _webhook_secret_from_env,
    )
    monkeypatch.setattr(
        "app.obsidian.vault_watcher.ObsidianVaultWatcher.start",
        lambda _self, _loop: None,
    )
    monkeypatch.setattr(
        "app.obsidian.vault_watcher.ObsidianVaultWatcher.stop",
        lambda _self: None,
    )

    app_api = create_app()

    async def _override_db() -> AsyncIterator[_WebhookFakeSession]:
        yield _WebhookFakeSession()

    app_api.dependency_overrides[get_db_session] = _override_db

    with TestClient(app_api) as client:
        # Wrong secret -> 401
        res_bad = client.post(
            "/api/webhooks/telegram",
            json={"update_id": 1, "message": {"chat": {"id": 1, "type": "private"}}},
            headers={"x-telegram-bot-api-secret-token": "wrong"},
        )
        assert res_bad.status_code == 401

        # Group chat -> ignored cleanly
        res_group = client.post(
            "/api/webhooks/telegram",
            json={"update_id": 2, "message": {"chat": {"id": -1001, "type": "group"}}},
            headers={"x-telegram-bot-api-secret-token": "tg-sec-valid"},
        )
        assert res_group.status_code == 200
        assert res_group.json()["ignored"] == "non_private_chat"


def test_0007_telegram_tables_have_force_rls() -> None:
    """0007_telegram_links must enforce FORCE ROW LEVEL SECURITY on both tables."""
    m0007 = (
        Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0007_telegram_links.py"
    ).read_text(encoding="utf-8")
    for tbl in ("TelegramLink", "TelegramLinkCode"):
        assert f'ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY' in m0007
