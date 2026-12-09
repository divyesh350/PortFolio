"""Regression tests for Admin UI <-> FastAPI parity across Goals, Career Scout, and Settings."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient

from app.core.security import (
    SESSION_COOKIE_NAME,
    AdminSessionPayload,
    create_session_token,
)
from app.db.models.jarvis import JarvisSettings, JobApplication
from app.db.models.life_os import LifeArea, LifeGoal, WorkspaceProject
from app.db.session import get_db_session
from app.main import create_app
from tests.fakes import TEST_SECRET, make_enc_secret
from tests.fakes import FakeResult as _FakeResult


class _ParityFakeSession:
    def __init__(self) -> None:
        now = datetime.now(UTC)
        self.areas = [
            LifeArea(
                id="area_1",
                slug="career",
                name="Career",
                icon="briefcase",
                colorToken="gold",
                sortOrder=0,
                isArchived=False,
                createdAt=now,
                updatedAt=now,
            )
        ]
        self.goals = [
            LifeGoal(
                id="goal_parent",
                title="Staff AI Engineer",
                kind="custom",
                horizon="long",
                goalType="vision",
                status="active",
                areaId="area_1",
                parentGoalId=None,
                createdAt=now,
                updatedAt=now,
            ),
            LifeGoal(
                id="goal_child",
                title="Ship 3 Production Agents",
                kind="custom",
                horizon="short",
                goalType="numeric",
                status="active",
                target=3.0,
                current=1.0,
                unit="agents",
                areaId="area_1",
                parentGoalId="goal_parent",
                createdAt=now,
                updatedAt=now,
            ),
        ]
        self.projects = [
            WorkspaceProject(
                id="proj_1",
                title="JARVIS v11",
                status="active",
                priority="high",
                areaId="area_1",
                goalId="goal_parent",
                createdAt=now,
                updatedAt=now,
            )
        ]
        self.jobs = [
            JobApplication(
                id="job_li",
                company="LinkedIn Co",
                role="AI Engineer",
                status="saved",
                applyStatus="queued",
                sourceUrl="https://www.linkedin.com/jobs/view/12345",
                createdAt=now,
                updatedAt=now,
            ),
            JobApplication(
                id="job_gh",
                company="Acme AI",
                role="Staff AI Engineer",
                status="saved",
                applyStatus="queued",
                sourceUrl="https://boards.greenhouse.io/acme/jobs/999",
                createdAt=now,
                updatedAt=now,
            ),
        ]
        self.settings = JarvisSettings(
            id="default",
            placesAuthMode="api_key",
            browserlessRegion="lon",
            browserSessionMinutes=10,
            browserMonthlyUnitCap=15000,
            createdAt=now,
            updatedAt=now,
        )
        self.secrets: dict[str, Any] = {
            "google_places_api_key": make_enc_secret("google_places_api_key", "AIzaSyTestKey1234"),
            "browserless_token": make_enc_secret("browserless_token", "bl_test_token_5678"),
            "kernel_api_key": make_enc_secret("kernel_api_key", "knl_test_key_9012"),
        }
        for s in self.secrets.values():
            s.createdAt = now
            s.updatedAt = now

    async def execute(self, stmt: object, params: object = None) -> _FakeResult:
        sql = str(stmt)
        if 'FROM "LifeGoal"' in sql:
            return _FakeResult(scalars_list=self.goals)
        if 'FROM "LifeArea"' in sql:
            return _FakeResult(scalars_list=self.areas)
        if 'FROM "WorkspaceProject"' in sql:
            return _FakeResult(scalars_list=self.projects)
        if 'FROM "JarvisTask"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "HabitDefinition"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "HabitLog"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "FinanceEntry"' in sql:
            return _FakeResult(scalars_list=[])
        if 'FROM "JarvisSettings"' in sql:
            return _FakeResult(scalar=self.settings)
        if 'FROM "JobApplication"' in sql:
            if "WHERE" in sql and hasattr(stmt, "compile"):
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for val in compiled.params.values():
                    for j in self.jobs:
                        if j.id == val:
                            return _FakeResult(scalar=j)
                return _FakeResult(scalar=None)
            return _FakeResult(scalars_list=self.jobs)
        if 'FROM "ProviderSecret"' in sql:
            if sql.lstrip().upper().startswith("DELETE"):
                if hasattr(stmt, "compile"):
                    compiled = stmt.compile()  # type: ignore[attr-defined]
                    for val in compiled.params.values():
                        if val in self.secrets:
                            del self.secrets[val]
                            return _FakeResult(rowcount=1)
                return _FakeResult(rowcount=0)
            if hasattr(stmt, "compile"):
                compiled = stmt.compile()  # type: ignore[attr-defined]
                keys_requested: list[str] = []
                for val in compiled.params.values():
                    if isinstance(val, str):
                        keys_requested.append(val)
                    elif isinstance(val, (list, tuple)):
                        keys_requested.extend(str(item) for item in val)
                matched = [self.secrets[k] for k in keys_requested if k in self.secrets]
                if len(matched) == 1 and " IN " not in sql:
                    return _FakeResult(scalar=matched[0], scalars_list=matched)
                return _FakeResult(
                    scalar=matched[0] if matched else None,
                    scalars_list=matched,
                )
            return _FakeResult(scalars_list=list(self.secrets.values()))
        return _FakeResult()

    def add(self, obj: object) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"mock_{len(self.secrets) + 1}"  # type: ignore[attr-defined]
        now = datetime.now(UTC)
        if getattr(obj, "createdAt", None) is None:
            obj.createdAt = now  # type: ignore[attr-defined]
        if getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = now  # type: ignore[attr-defined]
        if hasattr(obj, "provider") and hasattr(obj, "ciphertext"):
            self.secrets[obj.provider] = obj  # type: ignore[attr-defined]

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: object) -> None:
        return None


def _authed_client(fake_db: _ParityFakeSession) -> TestClient:
    os.environ["AUTH_SECRET"] = TEST_SECRET
    app = create_app()

    async def _override_db() -> AsyncIterator[_ParityFakeSession]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)
    return client


def test_goals_endpoint_returns_hydrated_tree_flat_goals_and_areas() -> None:
    client = _authed_client(_ParityFakeSession())

    res = client.get("/api/admin/life-os/goals")
    assert res.status_code == 200
    data = res.json()
    assert set(data.keys()) == {"goals", "flatGoals", "areas"}
    assert len(data["areas"]) == 1
    assert data["areas"][0]["name"] == "Career"
    assert len(data["flatGoals"]) == 2
    assert len(data["goals"]) == 1

    root = data["goals"][0]
    assert root["id"] == "goal_parent"
    assert isinstance(root["childGoals"], list) and len(root["childGoals"]) == 1
    assert isinstance(root["projects"], list) and len(root["projects"]) == 1
    assert isinstance(root["habits"], list)
    assert isinstance(root["directTasks"], list)
    assert root["childGoals"][0]["id"] == "goal_child"
    assert root["childGoals"][0]["progressPct"] == 33

    short_res = client.get("/api/admin/life-os/goals?horizon=short")
    assert short_res.status_code == 200
    assert len(short_res.json()["goals"]) == 1
    assert short_res.json()["goals"][0]["id"] == "goal_child"


def test_jobs_scout_supports_get_and_post_actions() -> None:
    client = _authed_client(_ParityFakeSession())

    get_res = client.get("/api/admin/jobs/scout")
    assert get_res.status_code == 200
    body = get_res.json()
    assert "config" in body and "targetRoles" in body["config"]
    assert body["funnel"]["metrics"]["total"] == 2
    assert body["funnel"]["metrics"]["queued"] == 2

    cfg_res = client.post(
        "/api/admin/jobs/scout",
        json={
            "action": "update_config",
            "targetRoles": ["Staff AI Engineer"],
            "locations": ["Bengaluru"],
            "minMatchScore": 80,
            "dailyMaxQueued": 5,
        },
    )
    assert cfg_res.status_code == 200
    assert cfg_res.json()["config"]["minMatchScore"] == 80

    # LinkedIn aggregator is rejected for autonomous runner approval
    blocked_res = client.post(
        "/api/admin/jobs/scout",
        json={"action": "set_apply_status", "id": "job_li", "applyStatus": "approved_to_apply"},
    )
    assert blocked_res.status_code == 400

    # Greenhouse career page is allowed
    ok_res = client.post(
        "/api/admin/jobs/scout",
        json={"action": "set_apply_status", "id": "job_gh", "applyStatus": "approved_to_apply"},
    )
    assert ok_res.status_code == 200
    assert ok_res.json()["funnel"]["metrics"]["approvedToApply"] == 1

    run_res = client.post("/api/admin/jobs/scout", json={"action": "run_scout"})
    assert run_res.status_code == 200
    assert run_res.json()["success"] is True


def test_settings_cards_endpoints_return_expected_shapes() -> None:
    client = _authed_client(_ParityFakeSession())

    places = client.get("/api/admin/settings/places")
    assert places.status_code == 200
    assert places.json()["key"]["lastFour"] == "1234"
    assert places.json()["placesAuthMode"] == "api_key"

    mode_res = client.post(
        "/api/admin/settings/places",
        json={"action": "set_mode", "placesAuthMode": "auto", "googleCloudProjectId": "proj-123"},
    )
    assert mode_res.status_code == 200
    assert mode_res.json()["placesAuthMode"] == "auto"
    assert mode_res.json()["googleCloudProjectId"] == "proj-123"

    browserless = client.get("/api/admin/settings/browserless")
    assert browserless.status_code == 200
    b_data = browserless.json()
    assert b_data["status"]["token"]["lastFour"] == "5678"
    assert b_data["status"]["proxy"]["lastFour"] is None
    assert b_data["region"] == "lon"

    kernel = client.get("/api/admin/settings/kernel")
    assert kernel.status_code == 200
    assert kernel.json()["status"]["configured"] is True
    assert kernel.json()["status"]["lastFour"] == "9012"

    anchor = client.get("/api/admin/settings/anchor")
    assert anchor.status_code == 200
    assert anchor.json()["status"]["configured"] is False
    assert anchor.json()["status"]["source"] == "missing"

    runner_get = client.get("/api/admin/settings/runner-token")
    assert runner_get.status_code == 200
    assert runner_get.json()["status"]["source"] == "missing"

    runner_post = client.post("/api/admin/settings/runner-token", json={})
    assert runner_post.status_code == 200
    assert runner_post.json()["token"].startswith("jvr_")
    assert runner_post.json()["status"]["source"] == "database"
