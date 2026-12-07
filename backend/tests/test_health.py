"""Tests for FastAPI `/api/health` endpoint and failover status reporting."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.api import health as health_module
from app.db.session import DatabaseStatus
from app.main import create_app
from tests.fakes import FakeRedis


def test_health_endpoint_ok_and_failover_and_degraded(monkeypatch: object) -> None:
    app = create_app()
    client = TestClient(app)

    async def fake_check_local() -> DatabaseStatus:
        return DatabaseStatus(
            active_target="local",
            local_healthy=True,
            neon_configured=True,
            failover_mode=False,
        )

    fake_mgr = SimpleNamespace(check_health_and_route=fake_check_local)
    monkeypatch.setattr(health_module, "get_db_manager", lambda: fake_mgr)  # type: ignore[attr-defined]
    app.state.redis = FakeRedis(alive=True)

    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "database": "connected",
        "target": "local",
        "failoverMode": False,
        "redis": "connected",
    }

    async def fake_check_failover() -> DatabaseStatus:
        return DatabaseStatus(
            active_target="neon_failover",
            local_healthy=False,
            neon_configured=True,
            failover_mode=True,
        )

    fake_mgr.check_health_and_route = fake_check_failover
    resp_failover = client.get("/api/health")
    assert resp_failover.status_code == 200
    assert resp_failover.json()["target"] == "neon_failover"
    assert resp_failover.json()["failoverMode"] is True

    async def fake_check_down() -> DatabaseStatus:
        return DatabaseStatus(
            active_target="unavailable",
            local_healthy=False,
            neon_configured=False,
            failover_mode=False,
        )

    fake_mgr.check_health_and_route = fake_check_down
    app.state.redis = FakeRedis(alive=False)
    resp_down = client.get("/api/health")
    assert resp_down.status_code == 503
    assert resp_down.json()["status"] == "degraded"
    assert resp_down.json()["database"] == "unavailable"
