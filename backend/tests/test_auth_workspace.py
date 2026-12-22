"""Google Workspace connect callback with owner session and HTTPS return URLs."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
from fastapi.testclient import TestClient

from app.api import auth as auth_module
from app.core import auth as core_auth_module
from app.core.config import Settings
from app.core.security import SESSION_COOKIE_NAME, AdminSessionPayload, create_session_token
from app.main import create_app


def _settings() -> Settings:
    return Settings(
        NODE_ENV="production",
        AUTH_SECRET="0123456789abcdef0123456789abcdef",
        ADMIN_EMAIL="owner@mezudion.com",
        ADMIN_PASSWORD="local-admin-secret",
        GOOGLE_CLIENT_ID="test-client-id",
        GOOGLE_CLIENT_SECRET="test-client-secret",
        GOOGLE_REDIRECT_URI="https://divyesh.mezudion.com/api/auth/google/callback",
        PUBLIC_HOST="divyesh.mezudion.com",
        JARVIS_HOST="jarvis.mezudion.com",
    )


def test_workspace_callback_saves_tokens_with_owner_session(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]
    monkeypatch.setattr(core_auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    async def _passthrough_workspace(loaded: Settings) -> Settings:
        return loaded

    monkeypatch.setattr(auth_module, "workspace_settings", _passthrough_workspace)  # type: ignore[attr-defined]

    token = create_session_token(
        AdminSessionPayload(
            sub="admin",
            email="owner@mezudion.com",
            name="Owner",
            role="owner",
        ),
        secret_override=settings.auth_secret,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)

    connect = client.get(
        "/api/auth/google/connect-workspace?next=/settings",
        headers={"host": "jarvis.mezudion.com"},
        follow_redirects=False,
    )
    assert connect.status_code == 302
    state = parse_qs(urlsplit(connect.headers["location"]).query)["state"][0]
    decoded = jwt.decode(state, settings.auth_secret, algorithms=["HS256"])
    assert decoded["return_to"].startswith("https://jarvis.mezudion.com")

    from unittest.mock import AsyncMock

    saved: dict[str, object] = {}

    async def fake_save(session, **kwargs):
        saved.update(kwargs)

    fake_save_mock = AsyncMock(side_effect=fake_save)
    monkeypatch.setattr("app.services.gmail_monitor.save_google_tokens", fake_save_mock)

    class _FakeSession:
        async def __aenter__(self) -> _FakeSession:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

    class _FakeMgr:
        def get_active_session_maker(self):
            return lambda: _FakeSession()

    monkeypatch.setattr("app.db.session.get_db_manager", lambda: _FakeMgr())

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, data: dict[str, str]) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "access_token": "acc",
                    "refresh_token": "ref",
                    "scope": "openid email profile https://www.googleapis.com/auth/gmail.readonly",
                    "expires_in": 3600,
                },
            )

        async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "id": "g-1",
                    "email": "owner@mezudion.com",
                    "verified_email": True,
                    "name": "Owner",
                },
            )

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)  # type: ignore[attr-defined]

    client.cookies.set(auth_module.OAUTH_STATE_COOKIE, state)
    cb = client.get(
        f"/api/auth/google/callback?code=abc&state={state}",
        headers={"host": "jarvis.mezudion.com"},
        follow_redirects=False,
    )
    assert cb.status_code == 302
    assert cb.headers["location"] == "https://jarvis.mezudion.com/settings"
    assert saved.get("email") == "owner@mezudion.com"


def test_workspace_callback_requires_owner_role(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    connect = client.get(
        "/api/auth/google/connect-workspace",
        headers={"host": "jarvis.mezudion.com"},
        follow_redirects=False,
    )
    assert connect.status_code == 401
