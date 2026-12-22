"""Exercise the isolated login with no production secrets or network."""

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import auth
from app.core import auth as core_auth
from app.core.config import Settings
from app.core.security import SESSION_COOKIE_NAME, verify_session_token

LOGIN = "/api/auth/login"
PAIR = {"email": "tester@example.test", "password": "synthetic password 123!"}


@pytest.fixture
def sandbox(monkeypatch):
    settings = Settings(
        _env_file=None,
        ISOLATED_QA_STACK=True,
        QA_LOGIN_EMAIL=PAIR["email"],
        QA_LOGIN_PASSWORD=PAIR["password"],
        AUTH_SECRET="a" * 48,
        ADMIN_EMAIL="legacy@example.test",
        ADMIN_PASSWORD="legacy password 456!",
        DATABASE_URL="postgresql+asyncpg://staging@postgres:5432/jarvis_staging",
        REDIS_URL="redis://redis:6379/0",
    )
    monkeypatch.setattr(auth, "get_settings", lambda: settings)
    monkeypatch.setattr(core_auth, "get_settings", lambda: settings)
    monkeypatch.setattr(core_auth, "_LOCAL_RATE_STORE", {})
    app = FastAPI()
    app.include_router(auth.router)
    return TestClient(app, base_url="https://qa.example.test"), settings


def test_qa_session_scope_expiry_and_logout(sandbox):
    client, settings = sandbox
    assert client.get("/api/auth/me").status_code == 401
    assert client.post(LOGIN, json={**PAIR, "password": "incorrect"}).status_code == 401
    result = client.post(LOGIN, json=PAIR)
    assert result.status_code == 200
    cookie = result.headers["set-cookie"].lower()
    assert "domain=" not in cookie and "secure" in cookie and "httponly" in cookie
    assert "max-age=3600" in cookie
    token = client.cookies[SESSION_COOKIE_NAME]
    claims = jwt.decode(token, settings.auth_secret, algorithms=["HS256"])
    assert claims["exp"] - claims["iat"] == 3600
    assert verify_session_token(token, "b" * 48) is None
    user = client.get("/api/auth/me").json()["user"]
    assert user["sub"] == "qa-tester" and user["role"] == "user"
    client.post("/api/auth/logout", headers={"accept": "application/json"})
    assert client.get("/api/auth/me").status_code == 401


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("database_url", "postgresql://staging@postgres:5432/jarvis"),
        ("redis_url", "redis://other:6379/0"),
        ("qa_login_email", ""),
        ("qa_login_password", ""),
        ("qa_login_password", "short"),
        ("auth_secret", ""),
    ],
)
def test_qa_refuses_wrong_stack_or_incomplete_config(sandbox, field, value):
    client, settings = sandbox
    setattr(settings, field, value)
    result = client.post(LOGIN, json=PAIR)
    assert result.status_code == 503
    assert "set-cookie" not in result.headers


def test_credentials_do_not_unlock_production(sandbox):
    client, settings = sandbox
    settings.isolated_qa_stack = False
    assert client.post(LOGIN, json=PAIR).status_code == 401
    result = client.post(
        LOGIN, json={"email": settings.admin_email, "password": settings.admin_password}
    )
    assert result.json()["user"]["id"] == "admin"


def test_qa_rate_limit_and_no_owner_fallback(sandbox):
    client, settings = sandbox
    for _ in range(10):
        assert (
            client.post(
                LOGIN, json={"email": settings.admin_email, "password": settings.admin_password}
            ).status_code
            == 401
        )
    assert client.post(LOGIN, json=PAIR).status_code == 429
