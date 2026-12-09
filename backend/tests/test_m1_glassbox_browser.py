"""Tests for JARVIS v12 Milestone M1: Glass-Box SSE & Smart Browser Orchestrator."""

from __future__ import annotations

import asyncio
import json
import socket
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.fakes import TEST_SECRET, FakeRedis, FakeResult


def _make_auth_client(app: Any, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    from app.core.config import get_settings
    from app.core.security import SESSION_COOKIE_NAME, AdminSessionPayload, create_session_token

    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    client = TestClient(app)
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)
    return client


def test_browser_intent_router_spotify_disambiguation_and_overrides() -> None:
    from app.browser.intent_router import classify_browser_intent

    # 1. Ambiguous media/Spotify command in default "ask" mode -> Smart Disambiguation
    dec = classify_browser_intent(
        "open the browser then open spotify and play lofi music",
        browser_launch_default="ask",
    )
    assert dec.action == "ask_disambiguation"
    assert dec.is_media_or_drm is True
    assert dec.site_label == "Spotify"
    assert dec.target_url is not None
    assert dec.target_url.startswith("https://open.spotify.com/search/")
    assert "lofi" in dec.target_url.lower()

    # 2. Explicit Docker override -> start_docker
    docker_dec = classify_browser_intent(
        "open https://example.com in docker browser live view",
        browser_launch_default="ask",
    )
    assert docker_dec.action == "start_docker"
    assert docker_dec.target_url == "https://example.com"

    # 3. Explicit external override -> open_external even if default is docker
    ext_dec = classify_browser_intent(
        "open netflix in my own browser",
        browser_launch_default="docker",
    )
    assert ext_dec.action == "open_external"
    assert ext_dec.target_url == "https://www.netflix.com"

    # 4. Non-browser prompt -> none
    plain_dec = classify_browser_intent("log 500 expense for coffee", browser_launch_default="ask")
    assert plain_dec.action == "none"


@pytest.mark.asyncio
async def test_async_ssrf_guard_blocks_internal_hosts_and_private_dns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.browser.session_manager import (
        clear_ssrf_dns_cache,
        is_blocked_host_or_ip,
        validate_safe_target_url_async,
    )

    clear_ssrf_dns_cache()

    for blocked_url in (
        "http://localhost:3000",
        "http://127.0.0.1:8000/api/health",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.5:8080",
        "http://192.168.1.50",
        "http://api:8000/api/admin/state/summary",
        "http://postgres:5432",
        "http://redis:6379",
        "http://obsidian:3000",
        "http://svc.internal/secret",
    ):
        with pytest.raises(ValueError):
            await validate_safe_target_url_async(blocked_url)

    # Mock async getaddrinfo resolving an innocent hostname to a private IPv4 address
    loop = asyncio.get_running_loop()

    async def fake_getaddrinfo(
        host: str, port: object, *args: object, **kwargs: object
    ) -> list[tuple[Any, ...]]:
        if host == "rebind.evil.test":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.20.30.40", 0))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))]

    monkeypatch.setattr(loop, "getaddrinfo", fake_getaddrinfo)
    clear_ssrf_dns_cache()

    assert await is_blocked_host_or_ip("rebind.evil.test") is True
    with pytest.raises(ValueError, match="Blocked"):
        await validate_safe_target_url_async("https://rebind.evil.test/login")
    assert await is_blocked_host_or_ip("example.com") is False


@pytest.mark.asyncio
async def test_preflight_heartbeat_and_direct_session_launch_diagnostics(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.browser.provider_router import BrowserPreflightError, preflight_browser_launch
    from app.browser.session_manager import clear_ssrf_dns_cache
    from app.db.models.jarvis import BrowserSession, JarvisSettings
    from app.db.session import get_db_session
    from app.jobs.worker import WORKER_HEARTBEAT_KEY
    from app.main import create_app

    clear_ssrf_dns_cache()

    loop = asyncio.get_running_loop()

    async def fake_public_dns(
        host: str, port: object, *args: object, **kwargs: object
    ) -> list[tuple[Any, ...]]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))]

    monkeypatch.setattr(loop, "getaddrinfo", fake_public_dns)

    sessions_store: dict[str, BrowserSession] = {}

    class PreflightFakeDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisSettings"' in sql:
                return FakeResult(scalar=JarvisSettings(id="default", browserKillSwitch=False))
            if 'count("BrowserSession".id)' in sql:
                return FakeResult(scalar=0)
            if 'FROM "ProviderSecret"' in sql:
                return FakeResult(scalar=None)
            return FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, BrowserSession):
                obj.id = f"bs_pf_{len(sessions_store) + 1}"
                obj.startedAt = datetime.now(UTC)
                sessions_store[obj.id] = obj

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    fake_db: Any = PreflightFakeDb()
    redis = FakeRedis()

    # Worker heartbeat absent -> structured BROWSER_WORKER_OFFLINE
    with pytest.raises(BrowserPreflightError) as exc_info:
        await preflight_browser_launch(
            fake_db,
            redis,  # type: ignore[arg-type]
            url="https://example.com",
        )
    assert exc_info.value.code == "BROWSER_WORKER_OFFLINE"

    # Direct POST /api/jarvis/browser/sessions surfaces errorDiagnostic cleanly (503)
    app = create_app()
    app.state.redis = redis

    async def _override_db() -> AsyncIterator[Any]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    client = _make_auth_client(app, monkeypatch)

    offline_resp = client.post(
        "/api/jarvis/browser/sessions",
        json={"url": "https://example.com", "sessionKind": "general"},
    )
    assert offline_resp.status_code == 503
    offline_json = offline_resp.json()
    assert offline_json["errorDiagnostic"]["code"] == "BROWSER_WORKER_OFFLINE"
    assert offline_json["errorDiagnostic"]["remediationAction"]["type"] == "open_external"

    # SSRF target rejected at pre-flight (400)
    ssrf_resp = client.post(
        "/api/jarvis/browser/sessions",
        json={"url": "http://api:8000/secret", "sessionKind": "general"},
    )
    assert ssrf_resp.status_code == 400
    assert ssrf_resp.json()["errorDiagnostic"]["code"] == "BROWSER_SSRF_BLOCKED"

    # Worker heartbeat alive -> returns serialized session immediately
    import app.browser.session_manager as sm

    async def fake_enqueue(_sid: str) -> None:
        return None

    monkeypatch.setattr(sm, "enqueue_browser_session_job", fake_enqueue)
    redis.kv[WORKER_HEARTBEAT_KEY] = json.dumps({"ts": datetime.now(UTC).isoformat()})
    ok_resp = client.post(
        "/api/jarvis/browser/sessions",
        json={"url": "https://example.com", "sessionKind": "general"},
    )
    assert ok_resp.status_code == 201
    ok_json = ok_resp.json()
    assert ok_json["session"]["id"].startswith("bs_pf_")
    assert ok_json["session"]["sessionKind"] == "general"
    assert ok_json["session"]["targetUrl"] == "https://example.com"


@pytest.mark.asyncio
async def test_takeover_mutex_command_timeout_kill_abort_and_worker_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.browser.session_manager import (
        browser_ack_channel,
        browser_ctrl_channel,
        browser_latest_frame_key,
        browser_lock_key,
        send_browser_act_command,
        send_session_command,
    )
    from app.db.models.jarvis import BrowserSession
    from app.jobs.worker import cleanup_orphaned_local_sessions

    redis = FakeRedis()
    session_row = BrowserSession(
        id="bs_ctrl_1",
        provider="local_indian_ip",
        providerUsed="local_indian_ip",
        site="example.com",
        sourceUrl="https://example.com",
        targetUrl="https://example.com",
        mode="web_action",
        sessionKind="general",
        status="running",
        stage="ready",
        stepLogJson=[],
    )
    stuck_row = BrowserSession(
        id="bs_stuck_1",
        provider="local_indian_ip",
        providerUsed="local_indian_ip",
        site="spotify.com",
        sourceUrl="https://open.spotify.com",
        status="running",
        stepLogJson=[],
    )

    class CtrlFakeDb:
        def __init__(self) -> None:
            self.rows = {"bs_ctrl_1": session_row, "bs_stuck_1": stuck_row}

        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "BrowserSession"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if isinstance(v, str) and v in self.rows:
                        return FakeResult(scalar=self.rows[v])
                return FakeResult(scalars_list=[stuck_row])
            return FakeResult()

        async def commit(self) -> None:
            return None

    fake_db: Any = CtrlFakeDb()

    # 1. Take Over sets 600s lock and blocks AI browser_act commands
    await send_session_command(fake_db, redis, "bs_ctrl_1", "takeover")  # type: ignore[arg-type]
    assert redis.kv[browser_lock_key("bs_ctrl_1")] == "takeover"
    assert redis.ttls[browser_lock_key("bs_ctrl_1")] == 600

    blocked = await send_browser_act_command(
        fake_db,
        redis,  # type: ignore[arg-type]
        "bs_ctrl_1",
        action="click",
        target_description="Play",
    )
    assert blocked["ok"] is False
    assert blocked["blockedByUserControl"] is True

    # Input refreshes TTL
    redis.ttls[browser_lock_key("bs_ctrl_1")] = 120
    await send_session_command(
        fake_db,
        redis,  # type: ignore[arg-type]
        "bs_ctrl_1",
        "input",
        input_event={"type": "click", "x": 10, "y": 10},
    )
    assert redis.ttls[browser_lock_key("bs_ctrl_1")] == 600

    # Resume clears lock
    await send_session_command(fake_db, redis, "bs_ctrl_1", "resume")  # type: ignore[arg-type]
    assert browser_lock_key("bs_ctrl_1") not in redis.kv

    # 2. Ack succeeds cleanly when worker responds
    seen_count = len(redis.published)

    async def _worker_echo() -> None:
        while len(redis.published) == seen_count:
            redis.publish_event.clear()
            if len(redis.published) > seen_count:
                break
            await redis.publish_event.wait()
        last_ch, raw = redis.published[-1]
        if last_ch == browser_ctrl_channel("bs_ctrl_1"):
            cmd = json.loads(raw)
            if cmd.get("action") == "browser_act":
                await redis.publish(
                    browser_ack_channel(cmd["cmdId"]),
                    json.dumps({"ok": True, "url": "https://example.com", "title": "Example"}),
                )

    echo_task = asyncio.create_task(_worker_echo())
    act_ok = await send_browser_act_command(
        fake_db,
        redis,  # type: ignore[arg-type]
        "bs_ctrl_1",
        action="extract_text",
        target_description="body",
        timeout_seconds=2.0,
    )
    await echo_task
    assert act_ok["ok"] is True
    assert act_ok["title"] == "Example"

    # 3. Timeout triggers cleanly without hanging
    act_timeout = await send_browser_act_command(
        fake_db,
        redis,  # type: ignore[arg-type]
        "bs_ctrl_1",
        action="click",
        target_description="NeverAppears",
        timeout_seconds=0.05,
    )
    assert act_timeout["ok"] is False
    assert act_timeout["errorCode"] == "BROWSER_COMMAND_TIMEOUT"

    # 4. Kill aborts awaiting browser_act immediately
    async def _delayed_kill() -> None:
        await asyncio.sleep(0.03)
        await send_session_command(fake_db, redis, "bs_ctrl_1", "kill")  # type: ignore[arg-type]

    kill_task = asyncio.create_task(_delayed_kill())
    act_killed = await send_browser_act_command(
        fake_db,
        redis,  # type: ignore[arg-type]
        "bs_ctrl_1",
        action="click",
        target_description="SlowButton",
        timeout_seconds=5.0,
    )
    await kill_task
    assert act_killed["ok"] is False
    assert act_killed["errorCode"] == "BROWSER_SESSION_KILLED"

    # 5. Worker startup cleans orphaned local_indian_ip sessions + Redis lock/frame cache
    redis.kv[browser_lock_key("bs_stuck_1")] = "takeover"
    redis.kv[browser_latest_frame_key("bs_stuck_1")] = "base64"
    cleaned = await cleanup_orphaned_local_sessions(fake_db, redis)  # type: ignore[arg-type]
    assert cleaned == 1
    assert stuck_row.status == "failed"
    assert stuck_row.errorKind == "worker_restarted"
    assert stuck_row.endedAt is not None
    assert browser_lock_key("bs_stuck_1") not in redis.kv
    assert browser_latest_frame_key("bs_stuck_1") not in redis.kv


@pytest.mark.asyncio
async def test_local_runner_ssrf_route_guard_and_idle_tracker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.browser.local_runner import IdleReaperTracker, ssrf_route_guard
    from app.browser.session_manager import clear_ssrf_dns_cache

    clear_ssrf_dns_cache()
    loop = asyncio.get_running_loop()

    async def fake_dns(
        host: str, port: object, *args: object, **kwargs: object
    ) -> list[tuple[Any, ...]]:
        if host == "internal-alias.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 0))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))]

    monkeypatch.setattr(loop, "getaddrinfo", fake_dns)

    class FakeRoute:
        def __init__(self, url: str) -> None:
            self.request = type("Req", (), {"url": url})()
            self.aborted: str | None = None
            self.continued = False

        async def abort(self, reason: str = "blockedbyclient") -> None:
            self.aborted = reason

        async def continue_(self) -> None:
            self.continued = True

    blocked = FakeRoute("http://api:8000/api/admin/state/summary")
    await ssrf_route_guard(blocked)
    assert blocked.aborted == "blockedbyclient"
    assert blocked.continued is False

    dns_rebind = FakeRoute("https://internal-alias.example/steal")
    await ssrf_route_guard(dns_rebind)
    assert dns_rebind.aborted == "blockedbyclient"

    public_route = FakeRoute("https://open.spotify.com/search/lofi")
    await ssrf_route_guard(public_route)
    assert public_route.continued is True
    assert public_route.aborted is None

    tracker = IdleReaperTracker(timeout_seconds=10.0, now_fn=lambda: 100.0)
    assert tracker.is_expired(now=109.0) is False
    assert tracker.is_expired(now=110.0) is True
    tracker.touch(now=108.0)
    assert tracker.is_expired(now=115.0) is False
    assert tracker.is_expired(now=118.0) is True


def _parse_sse_events(raw_body: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_body.split("\n\n"):
        lines = [line for line in block.splitlines() if line.strip() and not line.startswith(":")]
        if not lines:
            continue
        ev_name = "message"
        data_parts: list[str] = []
        for line in lines:
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_parts.append(line[5:].strip())
        if data_parts:
            events.append((ev_name, json.loads("\n".join(data_parts))))
    return events


@pytest.mark.asyncio
async def test_sse_chat_spotify_glassbox_trace_and_error_diagnostic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.db.models.jarvis import JarvisMessage, JarvisSettings
    from app.db.session import get_db_session
    from app.main import create_app

    saved_messages: list[JarvisMessage] = []

    class ChatFakeDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisSettings"' in sql:
                return FakeResult(
                    scalar=JarvisSettings(
                        id="default",
                        assistantName="FRIDAY",
                        preferredAddress="Divyesh",
                        browserLaunchDefault="ask",
                    )
                )
            return FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, JarvisMessage):
                obj.id = f"msg_{len(saved_messages) + 1}"
                obj.createdAt = datetime.now(UTC)
                saved_messages.append(obj)

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    app = create_app()
    app.state.redis = FakeRedis()

    async def _override_db() -> AsyncIterator[Any]:
        yield ChatFakeDb()

    app.dependency_overrides[get_db_session] = _override_db
    client = _make_auth_client(app, monkeypatch)

    # 1. Spotify command -> Glass-Box step_* + Smart Disambiguation ActionChips + persisted executionTrace
    res = client.post(
        "/api/jarvis/chat",
        json={"message": "open the browser then open spotify and play lofi music"},
    )
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    event_names = [name for name, _ in events]
    assert "step_start" in event_names
    assert "step_complete" in event_names
    assert "done" in event_names
    assert "error" not in event_names

    done_payload = next(payload for name, payload in events if name == "done")
    chip_kinds = {c["kind"] for c in done_payload["actionChips"]}
    assert "browser_open_external" in chip_kinds
    assert "browser_start_docker" in chip_kinds
    assert len(done_payload["executionTrace"]["steps"]) >= 2
    assert saved_messages[-1].metadataJson is not None
    assert "executionTrace" in saved_messages[-1].metadataJson

    # 2. Unhandled exception in turn -> structured error_diagnostic (never silent/generic error)
    import app.api.jarvis as jarvis_api

    async def boom(*args: object, **kwargs: object) -> object:
        raise RuntimeError("Unexpected worker socket reset")

    monkeypatch.setattr(jarvis_api, "run_jarvis_turn", boom)
    err_res = client.post("/api/jarvis/chat", json={"message": "run diagnostics"})
    assert err_res.status_code == 200
    err_events = _parse_sse_events(err_res.text)
    diag = next((p for n, p in err_events if n == "error_diagnostic"), None)
    assert diag is not None
    assert diag["code"] == "CHAT_TURN_FAILED"
    assert "Unexpected worker socket reset" in diag["explanation"]
    assert diag["remediationAction"]["type"] == "retry"
