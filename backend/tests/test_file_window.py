from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api.browser_routes import profile
from app.core import test_window as window
from app.core.utils import resolve_account_scope
from app.db.session import get_db_session
from app.main import create_app
from tests.fakes import FakeRedis

LOGIN = "/api/auth/test/login"
STATUS = "/api/auth/test/status"
PROFILE = "/api/browser/candidate-profile"
ORIGIN = "https://jarvis.mezudion.com"
PAIR = {"email": "tester@example.test", "password": "synthetic-password-12345"}
DATA = f"JARVIS_TEST_EMAIL={PAIR['email']}\nJARVIS_TEST_PASSWORD={PAIR['password']}\n"


@pytest.fixture
def qa(monkeypatch, tmp_path):
    path = tmp_path / ".env.staging"
    monkeypatch.setattr(window, "WINDOW", path)
    app = create_app()
    app.state.redis = FakeRedis()

    async def db():
        yield object()

    app.dependency_overrides[get_db_session] = db

    async def scoped(_db):
        return SimpleNamespace(scope=resolve_account_scope())

    monkeypatch.setattr(profile, "get_or_create_candidate_profile", scoped)
    monkeypatch.setattr(
        profile,
        "serialize_candidate_profile",
        lambda row: {"tenant_id": row.scope.tenant_id, "owner_id": row.scope.owner_id},
    )
    client = TestClient(app, base_url=ORIGIN, headers={"origin": ORIGIN})
    return path, client


def test_window_closes_and_recreation_does_not_restore_access(qa):
    path, client = qa
    assert not client.get(STATUS).json()["enabled"]
    assert client.post(LOGIN, json=PAIR).status_code == 403
    path.write_text(DATA)
    path.chmod(0o600)
    assert client.get(STATUS).json()["enabled"]
    assert (
        client.post(LOGIN, json=PAIR, headers={"origin": "https://example.org"}).status_code == 403
    )
    assert client.post(LOGIN, json={**PAIR, "password": "wrong"}).status_code == 401
    result = client.post(LOGIN, json=PAIR)
    assert result.status_code == 200
    assert "Max-Age=3600" in result.headers["set-cookie"]
    assert client.get(STATUS).json()["authenticated"]
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/life-os/tasks").status_code == 401
    scope = client.get(PROFILE).json()
    assert scope["tenant_id"] == "test-window" and scope["owner_id"].startswith("tester-")
    path.unlink()
    assert client.get(PROFILE).status_code == 401
    assert not client.get(STATUS).json()["authenticated"]
    path.write_text(DATA)
    path.chmod(0o600)
    assert client.get(PROFILE).status_code == 401


def test_invalid_window_and_logout(qa):
    path, client = qa
    path.write_text(DATA)
    path.chmod(0o644)
    assert not client.get(STATUS).json()["enabled"]
    path.chmod(0o600)
    path.write_text("JARVIS_TEST_EMAIL=tester@example.test")
    assert not client.get(STATUS).json()["enabled"]
    path.write_text(DATA)
    assert client.post(LOGIN, json=PAIR).status_code == 200
    token = client.cookies[window.COOKIE]
    client.post("/api/auth/logout", headers={"accept": "application/json"})
    client.cookies.set(window.COOKIE, token)
    assert client.get(PROFILE).status_code == 401
