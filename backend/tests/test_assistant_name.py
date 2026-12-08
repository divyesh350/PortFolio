"""Tests for customizable assistant display name (`assistantName`) across FastAPI and helpers."""

from __future__ import annotations

from collections.abc import AsyncIterator
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.security import SESSION_COOKIE_NAME, AdminSessionPayload, create_session_token
from app.core.utils import (
    format_assistant_identity_directive,
    interpolate_assistant_name,
    resolve_assistant_name,
    strip_assistant_name_unsafe_chars,
    validate_assistant_name_input,
)
from app.db.session import get_db_session
from app.main import create_app
from tests.fakes import TEST_SECRET, FakeRedis
from tests.test_m2_routes import _FakeAsyncSession, _FakeResult


class _SettingsSession(_FakeAsyncSession):
    def __init__(self, settings_row: SimpleNamespace) -> None:
        super().__init__()
        self._settings = settings_row

    async def execute(self, stmt: object, params: object = None) -> _FakeResult:
        sql = str(stmt)
        if 'FROM "JarvisSettings"' in sql:
            return _FakeResult(scalar=self._settings)
        return await super().execute(stmt, params)


def test_assistant_name_sanitization_and_directives() -> None:
    assert strip_assistant_name_unsafe_chars("\x00<b>  Nova  </b>\n") == "Nova"
    assert validate_assistant_name_input("FRIDAY") == "FRIDAY"
    assert validate_assistant_name_input("A" * 24) == "A" * 24

    with pytest.raises(ValueError):
        validate_assistant_name_input("")
    with pytest.raises(ValueError):
        validate_assistant_name_input("<b></b>\x00")
    with pytest.raises(ValueError):
        validate_assistant_name_input("A" * 25)

    assert resolve_assistant_name(None) == "JARVIS"
    assert resolve_assistant_name(SimpleNamespace(assistantName="ATLAS")) == "ATLAS"
    assert (
        format_assistant_identity_directive("NOVA")
        == "Your display name is NOVA. Always refer to yourself as NOVA when asked your name."
    )
    assert interpolate_assistant_name("You are {{ASSISTANT_NAME}}.", "NOVA") == "You are NOVA."


def test_preferences_endpoints_persist_and_invalidate_assistant_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    get_settings.cache_clear()

    settings_row = SimpleNamespace(
        id="default",
        assistantName="JARVIS",
        orchestrationMode="auto",
        maxParallelAgents=4,
        ragTopK=4,
        preferredAddress="Boss",
        activeVoiceProvider="edge",
        activeVoiceId=None,
        voiceCallAutoSend=True,
        browserProviderStrategy="smart",
        browserKillSwitch=False,
        placesAuthMode="api_key",
        modelPreferences=None,
    )
    fake_db = _SettingsSession(settings_row)
    fake_redis = FakeRedis()
    fake_redis.kv["jarvis:hot:settings:v1"] = '{"assistantName":"JARVIS"}'
    fake_redis.kv["jarvis:state:v1"] = '{"assistantName":"JARVIS"}'

    test_app = create_app()

    async def _override_db() -> AsyncIterator[_FakeAsyncSession]:
        yield fake_db

    test_app.dependency_overrides[get_db_session] = _override_db
    test_app.state.redis = fake_redis

    try:
        client = TestClient(test_app)
        token = create_session_token(
            AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
            secret_override=TEST_SECRET,
        )
        client.cookies.set(SESSION_COOKIE_NAME, token)

        get_res = client.get("/api/admin/settings/preferences")
        assert get_res.status_code == 200
        assert get_res.json()["settings"]["assistantName"] == "JARVIS"

        bad_res = client.patch(
            "/api/admin/settings/preferences",
            json={"assistantName": "<script></script>"},
        )
        assert bad_res.status_code == 400

        too_long_res = client.patch(
            "/api/admin/settings/preferences",
            json={"assistantName": "X" * 25},
        )
        assert too_long_res.status_code == 400

        ok_res = client.patch(
            "/api/admin/settings/preferences",
            json={"assistantName": "<b>FRIDAY</b>"},
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["success"] is True
        assert settings_row.assistantName == "FRIDAY"
        assert "jarvis:hot:settings:v1" not in fake_redis.kv
        assert "jarvis:state:v1" not in fake_redis.kv

        after_res = client.get("/api/admin/settings/preferences")
        assert after_res.status_code == 200
        assert after_res.json()["settings"]["assistantName"] == "FRIDAY"
    finally:
        test_app.dependency_overrides.clear()
        get_settings.cache_clear()
