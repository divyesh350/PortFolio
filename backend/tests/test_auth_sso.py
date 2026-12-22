"""Tests for Google OAuth SSO, shared subdomain cookie, and logout across divyesh/jarvis."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient

from app.api import auth as auth_module
from app.core import auth as core_auth_module
from app.core.config import Settings
from app.core.security import SESSION_COOKIE_NAME
from app.main import create_app


def _make_test_settings() -> Settings:
    return Settings(
        NODE_ENV="production",
        AUTH_SECRET="0123456789abcdef0123456789abcdef",
        ADMIN_EMAIL="owner@mezudion.com",
        GOOGLE_CLIENT_ID="test-client-id",
        GOOGLE_CLIENT_SECRET="test-client-secret",
        GOOGLE_REDIRECT_URI="https://divyesh.mezudion.com/api/auth/google/callback",
        PUBLIC_HOST="divyesh.mezudion.com",
        JARVIS_HOST="jarvis.mezudion.com",
    )


def test_google_sso_shared_cookie_and_return_to_admin(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _make_test_settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]
    monkeypatch.setattr(core_auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    login_resp = client.get(
        "/api/auth/google/login?next=/admin",
        headers={
            "host": "divyesh.mezudion.com",
            "x-forwarded-host": "divyesh.mezudion.com",
            "x-forwarded-proto": "https",
        },
        follow_redirects=False,
    )
    assert login_resp.status_code == 302
    auth_location = login_resp.headers["location"]
    assert auth_location.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    state = parse_qs(urlsplit(auth_location).query)["state"][0]
    set_cookie_header = login_resp.headers.get("set-cookie", "")
    assert "Domain=.mezudion.com" in set_cookie_header

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, data: dict[str, str]) -> httpx.Response:
            return httpx.Response(200, json={"access_token": "tok"})

        async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
            return httpx.Response(
                200,
                json={"id": "g-123", "email": "owner@mezudion.com", "name": "Divyesh"},
            )

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)  # type: ignore[attr-defined]

    client.cookies.set(auth_module.OAUTH_STATE_COOKIE, state)
    cb_resp = client.get(
        f"/api/auth/google/callback?code=abc&state={state}",
        headers={
            "host": "divyesh.mezudion.com",
            "x-forwarded-host": "divyesh.mezudion.com",
            "x-forwarded-proto": "https",
        },
        follow_redirects=False,
    )
    assert cb_resp.status_code == 302
    assert cb_resp.headers["location"] == "https://divyesh.mezudion.com/admin"

    session_cookies = [
        v for v in cb_resp.headers.get_list("set-cookie") if v.startswith(f"{SESSION_COOKIE_NAME}=")
    ]
    assert len(session_cookies) == 1
    assert "Domain=.mezudion.com" in session_cookies[0]

    # Verify the same cookie works on jarvis.mezudion.com via /api/auth/me
    token_value = session_cookies[0].split("=", 1)[1].split(";", 1)[0]
    client.cookies.clear()
    client.cookies.set(SESSION_COOKIE_NAME, token_value)
    me_resp = client.get(
        "/api/auth/me",
        headers={"host": "jarvis.mezudion.com"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["user"]["email"] == "owner@mezudion.com"


def test_google_sso_unauthorized_email_redirects_to_login(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _make_test_settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    login_resp = client.get(
        "/api/auth/google/login?next=/admin",
        headers={"x-forwarded-host": "divyesh.mezudion.com", "x-forwarded-proto": "https"},
        follow_redirects=False,
    )
    state = parse_qs(urlsplit(login_resp.headers["location"]).query)["state"][0]

    class FakeAsyncClient:
        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def post(self, url: str, data: dict[str, str]) -> httpx.Response:
            return httpx.Response(200, json={"access_token": "tok"})

        async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
            return httpx.Response(
                200,
                json={"id": "g-999", "email": "intruder@example.com", "name": "Other"},
            )

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)  # type: ignore[attr-defined]

    client.cookies.set(auth_module.OAUTH_STATE_COOKIE, state)
    cb_resp = client.get(
        f"/api/auth/google/callback?code=abc&state={state}",
        headers={"x-forwarded-host": "divyesh.mezudion.com", "x-forwarded-proto": "https"},
        follow_redirects=False,
    )
    assert cb_resp.status_code == 302
    assert (
        cb_resp.headers["location"]
        == "https://divyesh.mezudion.com/admin/login?error=admin_email_mismatch"
    )


def test_local_google_login_stays_on_password_form(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _make_test_settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    login_resp = client.get(
        "/api/auth/google/login?next=/admin",
        headers={"host": "localhost:3000", "x-forwarded-proto": "http"},
        follow_redirects=False,
    )
    assert login_resp.status_code == 302
    assert (
        login_resp.headers["location"]
        == "http://localhost:3000/admin/login?error=password_required"
    )
    assert "accounts.google.com" not in login_resp.headers["location"]


def test_password_login_issues_admin_session(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _make_test_settings()
    settings.admin_password = "local-admin-secret"
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    denied = client.post(
        "/api/auth/login",
        json={"email": "owner@mezudion.com", "password": "wrong-password"},
        headers={"host": "localhost:3000"},
    )
    assert denied.status_code == 401

    ok = client.post(
        "/api/auth/login",
        json={"email": "Owner@Mezudion.com", "password": "local-admin-secret"},
        headers={"host": "localhost:3000"},
    )
    assert ok.status_code == 200
    assert ok.json()["user"]["email"] == "owner@mezudion.com"
    assert any(
        cookie.startswith(f"{SESSION_COOKIE_NAME}=") for cookie in ok.headers.get_list("set-cookie")
    )


def test_logout_clears_shared_cookie_for_json_and_form(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)
    settings = _make_test_settings()
    monkeypatch.setattr(auth_module, "get_settings", lambda: settings)  # type: ignore[attr-defined]

    json_resp = client.post(
        "/api/auth/logout",
        headers={
            "accept": "application/json",
            "x-forwarded-host": "divyesh.mezudion.com",
            "x-forwarded-proto": "https",
        },
    )
    assert json_resp.status_code == 200
    assert json_resp.json() == {"success": True}
    cookies = json_resp.headers.get_list("set-cookie")
    assert any(
        c.startswith(f"{SESSION_COOKIE_NAME}=") and "Domain=.mezudion.com" in c for c in cookies
    )

    form_resp = client.post(
        "/api/auth/logout",
        headers={
            "accept": "text/html",
            "x-forwarded-host": "divyesh.mezudion.com",
            "x-forwarded-proto": "https",
        },
        follow_redirects=False,
    )
    assert form_resp.status_code == 303
    assert form_resp.headers["location"] == "/admin/login"
