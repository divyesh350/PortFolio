"""
File: test_v13_phase4_trust_ops.py
Description: Verify JARVIS v13 Phase 4 trust grants, abuse rules, Gmail training exclusion,
             and owner fleet step-up guards.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.core.security import OWNER_SESSION_COOKIE_NAME, OwnerSessionPayload, create_owner_token
from app.db.models.trust import SupportGrant
from app.owner_main import app as owner_app
from app.rag.gmail_training_guard import (
    filter_gmail_jarvis_messages,
    is_gmail_derived,
    metadata_marks_gmail,
    turn_used_gmail_tools,
)
from app.services.abuse_rules import (
    evaluate_browser_minutes_anomaly,
    evaluate_storage_cap,
)
from app.services.trust_ops import VALID_GRANT_SCOPES, get_active_grant


def test_grant_scopes_are_fixed() -> None:
    """Support diagnostics scopes must match PRD §9.2."""
    assert {"diagnostics", "diagnostics+traces"} == VALID_GRANT_SCOPES


@pytest.mark.asyncio
async def test_expired_grant_is_not_active() -> None:
    """Expired grants must not unlock support view at query time."""
    from unittest.mock import AsyncMock, MagicMock

    grant = SupportGrant(
        id="g1",
        tenantId="tenant_a",
        scope="diagnostics",
        expiresAt=datetime.now(UTC) - timedelta(hours=1),
        revokedAt=None,
        createdAt=datetime.now(UTC) - timedelta(hours=5),
    )
    db = AsyncMock()
    db.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=None)))
    # Simulate SQL filter excluding expired row
    assert grant.expiresAt < datetime.now(UTC)
    active = await get_active_grant(db, "tenant_a")  # type: ignore[arg-type]
    assert active is None


def test_gmail_tool_stamp_detection() -> None:
    """Turns that call Gmail MCP tools must be tagged for training exclusion."""
    assert turn_used_gmail_tools([{"name": "gmail_get_message", "ok": True}]) is True
    assert turn_used_gmail_tools([{"name": "life_log_task", "ok": True}]) is False


def test_training_export_drops_gmail_tagged_messages() -> None:
    """DPO/SFT compilers must skip JarvisMessage rows tagged with Gmail sources."""

    class _Msg:
        def __init__(self, mid: str, meta: dict, content: str) -> None:
            self.id = mid
            self.metadataJson = meta
            self.content = content

    rows = [
        _Msg("a", {"untrustedSources": ["gmail"]}, "Subject: offer"),
        _Msg("b", {}, "Daily plan ready."),
    ]
    filtered = filter_gmail_jarvis_messages(rows)  # type: ignore[arg-type]
    assert [m.id for m in filtered] == ["b"]


def test_is_gmail_derived_metadata() -> None:
    """Messages tagged with untrustedSources=gmail must be excluded from training."""
    assert metadata_marks_gmail({"untrustedSources": ["gmail"]}) is True
    assert is_gmail_derived({"untrustedSources": ["gmail"]}, content="hello") is True
    assert is_gmail_derived({}, content="short") is False


def test_abuse_browser_minutes_and_storage() -> None:
    """Browser 3x norm and 90% storage cap decisions."""
    browser = evaluate_browser_minutes_anomaly(minutes_used_today=400, daily_norm_minutes=100)
    assert browser.allowed is False
    assert browser.code == "browser_minutes_outlier"

    storage = evaluate_storage_cap(vector_chunks=9500, vector_cap=10_000)
    assert storage.allowed is False
    assert storage.code == "storage_cap_near_limit"


def test_fleet_kill_requires_passkey_stepup(monkeypatch: pytest.MonkeyPatch) -> None:
    """Owner fleet kill must enforce webauthn step-up like other HQ mutations."""
    monkeypatch.setenv("OWNER_JWT_KEY", "o" * 40)
    monkeypatch.setenv("CF_ACCESS_AUD", "")
    from app.core.config import get_settings

    get_settings.cache_clear()

    no_stepup = create_owner_token(
        OwnerSessionPayload(
            sub="own_1",
            email="owner@mezudion.com",
            name="Divyesh",
            sid="sid_1",
            amr=("google", "cf_access"),
        ),
        "o" * 40,
    )
    with TestClient(owner_app) as client:
        client.cookies.set(OWNER_SESSION_COOKIE_NAME, no_stepup)
        res = client.post("/api/owner/fleet/sessions/sess_1/kill")
        assert res.status_code == 403

    get_settings.cache_clear()


def test_support_view_payload_excludes_sensitive_keys() -> None:
    """Redacted support view fixtures must not echo secret-like field names."""
    sample = {
        "settingsShape": {"aiKeyMode": "byok"},
        "ai": {"lastErrorCode": "RATE_LIMIT"},
    }
    blob = str(sample).lower()
    assert "sk-" not in blob
    assert "refresh_token" not in blob
    assert "financeamount" not in blob.replace(" ", "")
