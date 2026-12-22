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


WORK = "/api/auth/test/workspace"


@pytest.fixture
def workspace(qa, monkeypatch):
    from contextlib import nullcontext

    monkeypatch.setattr(FakeRedis, "lock", lambda *a, **kw: nullcontext(), raising=False)
    path, c = qa
    assert c.get(WORK).status_code == 401
    path.write_text(DATA)
    path.chmod(0o600)
    assert c.post(LOGIN, json=PAIR).is_success
    return path, c


def test_isolated_workspace(workspace):
    path, c = workspace
    assert c.get(WORK).headers["cache-control"] == "no-store"
    assert (
        c.post(
            WORK, json={"kind": "task", "text": "demo"}, headers={"origin": "https://evil.example"}
        ).status_code
        == 403
    )
    assert c.post(WORK, json={"kind": "gmail", "text": "demo", "send": True}).status_code == 422
    item = c.post(WORK, json={"kind": "task", "text": "demo"}).json()[0]
    assert (
        c.post(WORK, json={"kind": "complete", "target": item["id"]}).json()[0]["status"] == "done"
    )
    assert c.get("/api/life-os/tasks").status_code == 401
    path.unlink()
    assert c.get(WORK).status_code == 401
    assert c.post(WORK, json={"kind": "reset"}).status_code == 401
    path.write_text(DATA)
    path.chmod(0o600)
    assert c.post(LOGIN, json=PAIR).is_success
    assert item["id"] not in c.get(WORK).text


def test_agent_scope(workspace, monkeypatch):
    from app.api import qa_workspace

    _, c = workspace

    async def model(db, redis, **kw):
        assert db is None and redis is None and kw["free_only"] and not kw.get("tools")
        assert "synthetic-note" in kw["user_prompt"]
        return {"text": "demo answer", "attempts": ["one", "two"], "model": "demo"}

    monkeypatch.setattr(qa_workspace, "call_llm", model)
    c.post(WORK, json={"kind": "memory", "text": "synthetic-note"})
    for kind in ["chat", "research", "resume"]:
        assert c.post(WORK, json={"kind": kind, "text": "demo"}).json()[0]["status"] == "running"
        row = c.get(WORK).json()[0]
        assert row["answer"] == "demo answer" and row["attempts"] == 2
    assert "synthetic-note" not in c.post(WORK, json={"kind": "reset"}).text


@pytest.mark.asyncio
async def test_no_paid_fallback(monkeypatch):
    from app.services import llm_router as llm

    async def paid(*args, **kw):
        return [llm.ModelSpec("openai", "paid", "paid", "flagship", 98)], {"openai": "dummy"}

    monkeypatch.setattr(llm, "select_candidate_models", paid)
    result = await llm.call_llm(None, None, system_prompt="", user_prompt="test", free_only=True)
    assert result["unavailableReason"] == "no_eligible_models"


def test_parallel_runs_and_reset(workspace, monkeypatch):
    from app.api import qa_workspace

    _, c = workspace
    pending = []

    def queue(self, fn, *args):
        pending.append((fn, args))

    monkeypatch.setattr(qa_workspace.BackgroundTasks, "add_task", queue)
    for kind in ("chat", "resume", "research"):
        assert c.post(WORK, json={"kind": kind, "text": "queued demo"}).is_success
    assert len(pending) == 3
    assert c.post(WORK, json={"kind": "chat", "text": "fourth"}).status_code == 429
    assert c.post(WORK, json={"kind": "habit", "text": "walk"}).is_success
    assert "queued demo" not in c.post(WORK, json={"kind": "reset"}).text


def test_agent_failure_is_sanitized(workspace, monkeypatch):
    from app.api import qa_workspace

    _, c = workspace

    async def fail(*args, **kwargs):
        raise RuntimeError("private-provider-detail")

    monkeypatch.setattr(qa_workspace, "call_llm", fail)
    c.post(WORK, json={"kind": "research", "text": "demo"})
    result = c.get(WORK)
    assert result.json()[0]["status"] == "failed"
    assert "private-provider-detail" not in result.text
