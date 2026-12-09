"""Integration tests for Milestone M2 FastAPI endpoints (Auth, CMS, Life OS, Chat SSE, Telegram, Admin Ops)."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.core.security import (
    SESSION_COOKIE_NAME,
    AdminSessionPayload,
    create_session_token,
    hash_password,
)
from app.db.session import get_db_session
from app.main import create_app
from tests.fakes import TEST_SECRET
from tests.fakes import FakeResult as _FakeResult


class _FakeAsyncSession:
    def __init__(self, admin_row: object = None) -> None:
        self._admin = admin_row
        self.added: list[object] = []

    async def execute(self, stmt: object, params: object = None) -> _FakeResult:
        sql = str(stmt)
        if 'FROM "AdminUser"' in sql:
            return _FakeResult(scalar=self._admin)
        if 'FROM "ProviderSecret"' in sql:
            return _FakeResult(scalar=None, scalars_list=[])
        if 'FROM "JarvisSettings"' in sql:
            return _FakeResult(scalar=None)
        if 'FROM "PersonaRule"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "JarvisTask"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "HabitDefinition"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "HabitLog"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "LifeGoal"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "FinanceEntry"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "FinanceBudget"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "RecurringCommitment"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "ScheduleWindow"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "JarvisProposal"' in sql:
            return _FakeResult(scalar=None, scalars_list=[])
        if 'FROM "Project"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "Experience"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "SkillGroup"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "SkillMarqueeRow"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "LlmUsageLog"' in sql:
            return _FakeResult(scalars_list=[])
        return _FakeResult()

    def add(self, obj: object) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = "mock_id_1"
        if getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        self.added.append(obj)

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: object) -> None:
        return None


def _build_client(fake_db: _FakeAsyncSession) -> TestClient:
    os.environ["AUTH_SECRET"] = TEST_SECRET
    app = create_app()

    async def _override_db() -> AsyncIterator[_FakeAsyncSession]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    return TestClient(app)


def test_auth_login_me_and_logout_flow() -> None:
    admin = SimpleNamespace(
        id="adm_1",
        email="divyesh@example.com",
        name="Divyesh",
        passwordHash=hash_password("CorrectHorse!11"),
    )
    client = _build_client(_FakeAsyncSession(admin_row=admin))

    # Unauthenticated /me returns 401
    assert client.get("/api/admin/auth/me").status_code == 401

    # Bad password returns 401
    bad = client.post(
        "/api/admin/auth/login",
        json={"email": "divyesh@example.com", "password": "wrong"},
    )
    assert bad.status_code == 401

    # Valid login sets HttpOnly cookie and passes /me
    ok = client.post(
        "/api/admin/auth/login",
        json={"email": "divyesh@example.com", "password": "CorrectHorse!11"},
    )
    assert ok.status_code == 200
    assert ok.json()["user"]["email"] == "divyesh@example.com"
    assert SESSION_COOKIE_NAME in ok.cookies

    me = client.get("/api/admin/auth/me")
    assert me.status_code == 200
    assert me.json()["user"]["name"] == "Divyesh"

    out = client.post("/api/admin/auth/logout")
    assert out.status_code == 200


def test_protected_routes_require_admin_and_public_portfolio_works() -> None:
    client = _build_client(_FakeAsyncSession())

    assert client.get("/api/admin/state/summary").status_code == 401
    assert client.get("/api/admin/usage/overview").status_code == 401
    assert client.get("/api/admin/schedules").status_code == 401

    pub = client.get("/api/portfolio")
    assert pub.status_code == 200
    assert set(pub.json().keys()) == {
        "projects",
        "experiences",
        "skillGroups",
        "marqueeRows",
        "hasActiveResume",
    }


def test_admin_sse_chat_deterministic_greeting_and_state_summary() -> None:
    client = _build_client(_FakeAsyncSession())
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)

    summary = client.get("/api/admin/state/summary")
    assert summary.status_code == 200
    payload = summary.json()
    assert payload["tasks"]["openCount"] == 0
    assert payload["tasks"]["open"] == []
    assert payload["tasks"]["recentlyCompleted"] == []
    assert payload["goals"] == {"total": 0, "activeCount": 0, "items": []}
    assert payload["habits"] == {"total": 0, "doneToday": 0, "pendingToday": 0, "items": []}
    assert "money" in payload and payload["money"]["loanConfigured"] is False
    assert payload["schedules"] == {"total": 0, "activeCount": 0, "items": []}
    assert payload["services"]["totalCount"] >= 2
    assert payload["setup"]["remainingCount"] >= 1

    light_summary = client.get("/api/admin/state/summary?includeHealth=false&includeSetup=false")
    assert light_summary.status_code == 200
    light_payload = light_summary.json()
    assert light_payload["services"] == {
        "liveCount": 0,
        "totalCount": 0,
        "degradedCount": 0,
        "items": [],
        "errorsToday": 0,
    }
    assert light_payload["setup"] == {"remainingCount": 0, "items": []}

    usage = client.get("/api/admin/usage/overview")
    assert usage.status_code == 200
    assert usage.json()["summary"]["totalRequests"] == 0

    schedules = client.get("/api/admin/schedules")
    assert schedules.status_code == 200
    assert schedules.json()["engine"] == "arq"

    # 0ms deterministic greeting over SSE
    chat_resp = client.post("/api/jarvis/chat", json={"message": "hello jarvis"})
    assert chat_resp.status_code == 200
    body = chat_resp.text
    assert "event: token" in body
    assert "event: done" in body
    assert "Hey Divyesh" in body
