"""Wave 0 §3.1: vault-first OAuth bundle and Telegram alert fallback."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app.api import auth as auth_module
from app.api.auth import workspace_settings
from app.core import auth as core_auth_module
from app.core.config import Settings
from app.core.storage_guard import send_telegram_alert
from app.core.utils import resolve_account_scope
from app.db.models.jarvis import ProviderSecret
from app.main import create_app
from app.services.secrets import resolve_secret
from tests.fakes import FakeResult


def _settings(**overrides: str) -> Settings:
    payload = {
        "NODE_ENV": "test",
        "AUTH_SECRET": "0123456789abcdef0123456789abcdef",
        "GOOGLE_CLIENT_ID": "env-client-id",
        "GOOGLE_CLIENT_SECRET": "env-client-secret",
        "GOOGLE_REDIRECT_URI": "https://example.test/api/auth/google/callback",
        "TELEGRAM_BOT_TOKEN": "env-bot-token",
        "TELEGRAM_CHAT_ID": "env-chat-id",
        "MY_TELEGRAM_CHAT_ID": "env-my-chat-id",
    }
    payload.update(overrides)
    return Settings(**payload)


class _BoomSession:
    async def __aenter__(self) -> _BoomSession:
        raise SQLAlchemyError("db down")

    async def __aexit__(self, *args: object) -> None:
        return None


class _BoomMaker:
    def __call__(self) -> _BoomSession:
        return _BoomSession()


@pytest.mark.asyncio
async def test_workspace_settings_falls_back_to_env_on_db_outage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings()
    monkeypatch.setattr(
        "app.db.session.get_db_manager",
        lambda: SimpleNamespace(get_active_session_maker=lambda: _BoomMaker()),
    )
    loaded = await workspace_settings(settings)
    assert loaded.google_client_id == "env-client-id"
    assert loaded.google_client_secret == "env-client-secret"
    assert loaded.google_redirect_uri == "https://example.test/api/auth/google/callback"


@pytest.mark.asyncio
async def test_workspace_settings_overlays_vault_bundle(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _settings()

    class _OkSession:
        async def __aenter__(self) -> _OkSession:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

    class _OkMaker:
        def __call__(self) -> _OkSession:
            return _OkSession()

    async def _vault(_db: object, keys: list[str]) -> dict[str, str]:
        assert keys == ["google_client_id", "google_client_secret", "google_redirect_uri"]
        return {
            "google_client_id": "vault-client-id",
            "google_client_secret": "vault-client-secret",
            "google_redirect_uri": "https://vault.test/callback",
        }

    monkeypatch.setattr(
        "app.db.session.get_db_manager",
        lambda: SimpleNamespace(get_active_session_maker=lambda: _OkMaker()),
    )
    monkeypatch.setattr("app.services.secrets.resolve_many_secrets", _vault)
    loaded = await workspace_settings(settings)
    assert loaded.google_client_id == "vault-client-id"
    assert loaded.google_client_secret == "vault-client-secret"
    assert loaded.google_redirect_uri == "https://vault.test/callback"


@pytest.mark.asyncio
async def test_telegram_alert_prefers_chat_id_then_my_chat_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(TELEGRAM_CHAT_ID="", MY_TELEGRAM_CHAT_ID="fallback-my-chat")
    monkeypatch.setattr("app.core.storage_guard.get_settings", lambda: settings)
    monkeypatch.setattr(
        "app.db.session.get_db_manager",
        lambda: SimpleNamespace(get_active_session_maker=lambda: _BoomMaker()),
    )

    posted: dict[str, Any] = {}

    class _Resp:
        is_success = True

    class _Client:
        def __init__(self, timeout: float) -> None:
            posted["timeout"] = timeout

        async def __aenter__(self) -> _Client:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, json: dict[str, str]) -> _Resp:
            posted["url"] = url
            posted["json"] = json
            return _Resp()

    monkeypatch.setattr("app.core.storage_guard.httpx.AsyncClient", _Client)
    ok = await send_telegram_alert("disk high")
    assert ok is True
    assert posted["timeout"] == 10.0
    assert posted["json"]["chat_id"] == "fallback-my-chat"
    assert "env-bot-token" in posted["url"]


@pytest.mark.asyncio
async def test_invalid_vault_ciphertext_falls_back_to_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AUTH_SECRET", "0123456789abcdef0123456789abcdef")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-env-after-bad-cipher")

    scope = resolve_account_scope()
    bad_row = ProviderSecret(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        keyName="openai",
        category="llm",
        label="OpenAI",
        encryptedValue="not-valid",
        iv="not-valid",
        authTag="not-valid",
        lastFour="0000",
        isActive=True,
    )

    class _Session:
        async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
            del stmt, params
            return FakeResult(scalar=bad_row)

    value = await resolve_secret(_Session(), "openai")  # type: ignore[arg-type]
    assert value == "sk-env-after-bad-cipher"


def _oauth_settings(**overrides: str) -> Settings:
    payload = {
        "NODE_ENV": "production",
        "AUTH_SECRET": "0123456789abcdef0123456789abcdef",
        "ADMIN_EMAIL": "owner@mezudion.com",
        "GOOGLE_CLIENT_ID": "consent-client-id",
        "GOOGLE_CLIENT_SECRET": "consent-client-secret",
        "GOOGLE_REDIRECT_URI": "https://divyesh.mezudion.com/api/auth/google/callback",
        "PUBLIC_HOST": "divyesh.mezudion.com",
        "JARVIS_HOST": "jarvis.mezudion.com",
    }
    payload.update(overrides)
    return Settings(**payload)


def _public_headers() -> dict[str, str]:
    return {
        "host": "divyesh.mezudion.com",
        "x-forwarded-host": "divyesh.mezudion.com",
        "x-forwarded-proto": "https",
    }


def test_api_and_worker_both_load_repo_dotenv() -> None:
    root = Path(__file__).resolve().parents[1]
    main_src = (root / "app" / "main.py").read_text(encoding="utf-8")
    worker_src = (root / "app" / "browser" / "worker.py").read_text(encoding="utf-8")
    assert "async def lifespan" in main_src
    assert "async def startup" in worker_src
    lifespan = main_src.split("async def lifespan", 1)[1].split("\nasync def ", 1)[0]
    startup = worker_src.split("async def startup", 1)[1].split("\nasync def ", 1)[0]
    assert lifespan.index("load_repo_dotenv()") < lifespan.index("get_settings()")
    assert startup.index("load_repo_dotenv()") < startup.index("get_settings()")


def test_google_callback_uses_bundle_reloaded_after_consent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = create_app()
    client = TestClient(app)
    consent = _oauth_settings()
    rotated = _oauth_settings(
        GOOGLE_CLIENT_ID="rotated-client-id",
        GOOGLE_CLIENT_SECRET="rotated-client-secret",
        GOOGLE_REDIRECT_URI="https://divyesh.mezudion.com/api/auth/google/rotated",
    )
    monkeypatch.setattr(auth_module, "get_settings", lambda: consent)
    monkeypatch.setattr(core_auth_module, "get_settings", lambda: consent)

    calls = {"n": 0}

    async def _reload(_settings: Settings) -> Settings:
        calls["n"] += 1
        return consent if calls["n"] == 1 else rotated

    monkeypatch.setattr(auth_module, "workspace_settings", _reload)

    login_resp = client.get(
        "/api/auth/google/login?next=/admin",
        headers=_public_headers(),
        follow_redirects=False,
    )
    assert login_resp.status_code == 302
    query = parse_qs(urlsplit(login_resp.headers["location"]).query)
    assert query["client_id"] == ["consent-client-id"]
    assert query["redirect_uri"] == ["https://divyesh.mezudion.com/api/auth/google/callback"]
    state = query["state"][0]

    posted: dict[str, str] = {}

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, data: dict[str, str]) -> httpx.Response:
            posted.update(data)
            return httpx.Response(200, json={"access_token": "tok"})

        async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
            return httpx.Response(
                200,
                json={"id": "g-123", "email": "owner@mezudion.com", "name": "Divyesh"},
            )

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)
    client.cookies.set(auth_module.OAUTH_STATE_COOKIE, state)
    cb_resp = client.get(
        f"/api/auth/google/callback?code=abc&state={state}",
        headers=_public_headers(),
        follow_redirects=False,
    )
    assert cb_resp.status_code == 302
    assert posted["client_id"] == "rotated-client-id"
    assert posted["client_secret"] == "rotated-client-secret"
    assert posted["redirect_uri"] == "https://divyesh.mezudion.com/api/auth/google/rotated"


def test_google_callback_revoked_credentials_fail_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _oauth_settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)
    monkeypatch.setattr(core_auth_module, "get_settings", lambda: settings)

    async def _passthrough(loaded: Settings) -> Settings:
        return loaded

    monkeypatch.setattr(auth_module, "workspace_settings", _passthrough)

    login_resp = client.get(
        "/api/auth/google/login?next=/admin",
        headers=_public_headers(),
        follow_redirects=False,
    )
    state = parse_qs(urlsplit(login_resp.headers["location"]).query)["state"][0]

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, data: dict[str, str]) -> httpx.Response:
            return httpx.Response(401, json={"error": "invalid_client"})

        async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
            raise AssertionError("userinfo must not run after a revoked token exchange")

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)
    client.cookies.set(auth_module.OAUTH_STATE_COOKIE, state)
    cb_resp = client.get(
        f"/api/auth/google/callback?code=abc&state={state}",
        headers=_public_headers(),
        follow_redirects=False,
    )
    assert cb_resp.status_code == 302
    assert "error=oauth_failed" in cb_resp.headers["location"]
    assert "portfolio_admin_session=" not in cb_resp.headers.get("set-cookie", "")


@pytest.mark.asyncio
async def test_telegram_alert_prefers_vault_over_env(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _settings()
    monkeypatch.setattr("app.core.storage_guard.get_settings", lambda: settings)

    class _OkSession:
        async def __aenter__(self) -> _OkSession:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

    class _OkMaker:
        def __call__(self) -> _OkSession:
            return _OkSession()

    async def _vault(_session: object, key: str) -> str:
        return {"telegram_bot": "vault-bot-token", "telegram_chat": "vault-chat-id"}[key]

    monkeypatch.setattr(
        "app.db.session.get_db_manager",
        lambda: SimpleNamespace(get_active_session_maker=lambda: _OkMaker()),
    )
    monkeypatch.setattr("app.services.secrets.resolve_secret", _vault)

    posted: dict[str, Any] = {}

    class _Resp:
        is_success = True

    class _Client:
        def __init__(self, timeout: float) -> None:
            posted["timeout"] = timeout

        async def __aenter__(self) -> _Client:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, json: dict[str, str]) -> _Resp:
            posted["url"] = url
            posted["json"] = json
            return _Resp()

    monkeypatch.setattr("app.core.storage_guard.httpx.AsyncClient", _Client)
    ok = await send_telegram_alert("disk high")
    assert ok is True
    assert posted["json"]["chat_id"] == "vault-chat-id"
    assert "vault-bot-token" in posted["url"]
    assert "env-bot-token" not in posted["url"]
