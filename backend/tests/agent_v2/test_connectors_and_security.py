"""Tests for T12 Composio gated adapter contract and T02/T06/T07 isolation invariants."""

from __future__ import annotations

from typing import Any

import pytest

from app.services.agent_runtime.adapters.composio import ComposioAdapter
from app.services.agent_runtime.contracts import ToolErrorCode


class _FakeComposioClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self.discover_count = 0

    async def list_connected_tools(self, *, entity_id: str) -> list[dict[str, Any]]:
        self.discover_count += 1
        return [{"name": "github_list_prs", "entity": entity_id}]

    async def execute_action(
        self, *, entity_id: str, action: str, arguments: dict[str, Any]
    ) -> dict[str, Any]:
        self.calls.append((entity_id, action, arguments))
        return {"ok": True, "prs": []}


@pytest.mark.asyncio
async def test_T12_composio_disabled_by_default_and_caches_when_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _FakeComposioClient()
    adapter = ComposioAdapter(client=fake, cache_ttl_seconds=60)

    monkeypatch.delenv("JARVIS_COMPOSIO_ENABLED", raising=False)
    assert not adapter.is_available()
    blocked = await adapter.execute(
        call_id="c1", scope_key="t1:u1", action="github_list_prs", arguments={}
    )
    assert blocked.status == "blocked"
    assert blocked.error_code == ToolErrorCode.UNSUPPORTED
    assert fake.calls == []

    monkeypatch.setenv("JARVIS_COMPOSIO_ENABLED", "true")
    assert adapter.is_available()
    first = await adapter.discover_tools(scope_key="t1:u1")
    second = await adapter.discover_tools(scope_key="t1:u1")
    assert first == second
    assert fake.discover_count == 1
    adapter.invalidate(scope_key="t1:u1")
    await adapter.discover_tools(scope_key="t1:u1")
    assert fake.discover_count == 2

    res = await adapter.execute(
        call_id="c2", scope_key="t1:u1", action="github_list_prs", arguments={"repo": "x"}
    )
    assert res.status == "ok"
    assert res.provider == "composio"
    assert fake.calls == [("t1:u1", "github_list_prs", {"repo": "x"})]


@pytest.mark.asyncio
async def test_A15_ssrf_dns_failure_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    from app.browser import session_manager

    def _boom(*_args: Any, **_kwargs: Any) -> Any:
        raise OSError("DNS timeout")

    monkeypatch.setattr(socket, "getaddrinfo", _boom)
    assert await session_manager.is_blocked_host_or_ip("unreachable.example.test") is True


def test_T02_csrf_middleware_blocks_cross_origin_cookie_mutation() -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.core.request_middleware import CsrfOriginMiddleware

    mini = FastAPI()
    mini.add_middleware(CsrfOriginMiddleware)

    @mini.post("/api/mutate")
    async def _mutate() -> dict[str, bool]:
        return {"ok": True}

    client = TestClient(mini)
    client.cookies.set("portfolio_admin_session", "fake-jwt")
    bad = client.post("/api/mutate", headers={"Origin": "https://evil.attacker.example"})
    assert bad.status_code == 403
    assert bad.json()["error"]["code"] == "CSRF_ORIGIN_MISMATCH"

    good = client.post("/api/mutate", headers={"Origin": "https://jarvis.mezudion.com"})
    assert good.status_code == 200
