"""Tests for Milestone M5 Google Workspace MCP (/mcp/v1self), OAuth2 Vault, and Two-Way Google Tasks Sync."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.agents.workflow import _detect_google_namespaces, run_jarvis_turn
from app.core.security import (
    SESSION_COOKIE_NAME,
    AdminSessionPayload,
    create_session_token,
)
from app.db.models.jarvis import JarvisProposal, JarvisSettings, ProviderSecret
from app.db.models.life_os import JarvisTask
from app.db.session import get_db_session
from app.google_workspace.auth import (
    GOOGLE_ACCESS_TOKEN_CACHE_KEY,
    GoogleAuthError,
    assert_google_request_url_allowed,
    assert_google_scopes_safe,
    build_google_consent_url,
    create_google_oauth_state,
    exchange_google_code_for_tokens,
    get_google_access_token,
    google_authorized_fetch,
    verify_google_oauth_state,
)
from app.google_workspace.mcp_client import (
    assert_google_mcp_tool_allowed,
    call_google_mcp_tool,
    get_google_tool_catalog,
)
from app.google_workspace.tasks_sync import (
    delete_google_task_remote,
    push_task_to_google,
    sync_google_tasks_two_way,
)
from app.main import create_app
from app.router.model_factory import CompletionResult
from app.router.schema_normalizer import (
    MAX_BOUND_TOOL_TOKENS,
    estimate_tool_schema_tokens,
    slice_tools_by_namespaces,
)
from tests.fakes import TEST_SECRET, FakeRedis
from tests.fakes import FakeResult as _FakeResult
from tests.fakes import make_enc_secret as _enc_secret


@pytest.mark.asyncio
async def test_google_oauth_security_vault_and_401_refresh(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    with pytest.raises(GoogleAuthError):
        assert_google_scopes_safe(["https://www.googleapis.com/auth/gmail.send"])
    with pytest.raises(GoogleAuthError):
        assert_google_scopes_safe(["https://mail.google.com/"])
    with pytest.raises(GoogleAuthError):
        assert_google_request_url_allowed(
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
        )

    state = create_google_oauth_state("admin_1", TEST_SECRET)
    assert verify_google_oauth_state(state, TEST_SECRET) == {"sub": "admin_1"}
    assert verify_google_oauth_state("tampered.jwt.value", TEST_SECRET) is None

    consent = build_google_consent_url(
        client_id="cid_v11",
        redirect_uri="https://divyesh.mezudion.com/api/admin/settings/google/callback",
        state=state,
    )
    assert "gmail.modify" in consent
    assert "https%3A%2F%2Fwww.googleapis.com%2Fauth%2Ftasks" in consent
    assert "documents" in consent
    assert "spreadsheets" in consent
    assert "gmail.send" not in consent

    secrets_store: dict[str, ProviderSecret] = {
        "google_client_id": _enc_secret("google_client_id", "123.apps.googleusercontent.com"),
        "google_client_secret": _enc_secret("google_client_secret", "GOCSPX-secret-val"),
    }
    settings_row = JarvisSettings(id="default")

    class FakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "ProviderSecret"' in sql:
                if "IN" in sql:
                    return _FakeResult(scalars_list=list(secrets_store.values()))
                for key in ("google_client_id", "google_client_secret", "google_refresh_token"):
                    if key in repr(getattr(stmt, "whereclause", "")):
                        return _FakeResult(scalar=secrets_store.get(key))
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for val in compiled.params.values():
                    if val in secrets_store:
                        return _FakeResult(scalar=secrets_store[val])
                return _FakeResult(scalar=None)
            if 'FROM "JarvisSettings"' in sql:
                return _FakeResult(scalar=settings_row)
            return _FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, ProviderSecret):
                if getattr(obj, "updatedAt", None) is None:
                    obj.updatedAt = datetime.now(UTC)
                secrets_store[obj.provider] = obj

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            if getattr(obj, "updatedAt", None) is None:
                obj.updatedAt = datetime.now(UTC)  # type: ignore[attr-defined]

    fake_db: Any = FakeDb()
    redis = FakeRedis()

    call_log: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        call_log.append(url)
        if "oauth2.googleapis.com/token" in url:
            body = request.content.decode("utf-8")
            if "grant_type=authorization_code" in body:
                return httpx.Response(
                    200,
                    json={
                        "access_token": "tok_initial_1",
                        "refresh_token": "ref_tok_1",
                        "scope": "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/tasks",
                    },
                )
            return httpx.Response(200, json={"access_token": "tok_refreshed_2"})
        if "userinfo" in url:
            return httpx.Response(200, json={"email": "divyesh@mezudion.com"})
        if request.headers.get("Authorization") == "Bearer tok_initial_1":
            return httpx.Response(401, json={"error": "expired"})
        return httpx.Response(200, json={"items": [{"id": "primary"}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        exch = await exchange_google_code_for_tokens(
            fake_db,
            redis,  # type: ignore[arg-type]
            code="code_123",
            redirect_uri="https://divyesh.mezudion.com/api/admin/settings/google/callback",
            http_client=client,
        )
        assert exch["connectedEmail"] == "divyesh@mezudion.com"
        assert exch["hasRefreshToken"] is True
        assert redis.kv[GOOGLE_ACCESS_TOKEN_CACHE_KEY] == "tok_initial_1"
        assert redis.ttls[GOOGLE_ACCESS_TOKEN_CACHE_KEY] == 3000

        # Cached read avoids refresh call
        tok = await get_google_access_token(fake_db, redis, http_client=client)  # type: ignore[arg-type]
        assert tok == "tok_initial_1"

        # 401 automatically clears cache, refreshes once, and retries
        res = await google_authorized_fetch(
            fake_db,
            redis,  # type: ignore[arg-type]
            "GET",
            "https://www.googleapis.com/calendar/v3/users/me/calendarList",
            http_client=client,
        )
        assert res.status_code == 200
        assert redis.kv[GOOGLE_ACCESS_TOKEN_CACHE_KEY] == "tok_refreshed_2"

    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_google_mcp_tool_slicing_draft_chip_and_proposal_gate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()
    redis = FakeRedis()
    redis.kv[GOOGLE_ACCESS_TOKEN_CACHE_KEY] = "access_ok"

    # 1. Hard-block dangerous tools
    with pytest.raises(GoogleAuthError):
        assert_google_mcp_tool_allowed("google_gmail", "send_message")
    with pytest.raises(GoogleAuthError):
        assert_google_mcp_tool_allowed("google_drive", "delete_file")

    # 2. Dynamic catalog loads only requested slices & caches 24h in Redis, <= 2.2k tokens
    catalog = await get_google_tool_catalog(
        None,
        redis,  # type: ignore[arg-type]
        ["google_docs", "google_sheets", "google_gmail"],
    )
    assert "google_docs" in catalog
    assert "google_calendar" not in catalog
    assert redis.ttls["jarvis:google:mcp:tools:v1:google_docs"] == 86400
    sliced = slice_tools_by_namespaces(catalog, ["google_docs", "google_sheets", "google_gmail"])
    assert 0 < len(sliced) <= 11
    assert estimate_tool_schema_tokens(sliced) <= MAX_BOUND_TOOL_TOKENS

    proposals: list[JarvisProposal] = []

    class FakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            return _FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, JarvisProposal):
                if not getattr(obj, "id", None):
                    obj.id = f"prop_{len(proposals) + 1}"
                proposals.append(obj)

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    fake_db: Any = FakeDb()
    invoked_calls: list[tuple[str, str, dict[str, Any]]] = []

    async def mock_mcp_invoker(
        endpoint: str, token: str, raw_tool: str, arguments: dict[str, Any]
    ) -> object:
        invoked_calls.append((endpoint, raw_tool, arguments))
        if raw_tool == "create_draft":
            return SimpleNamespace(
                isError=False,
                structuredContent={
                    "id": "r-draft-987654",
                    "leaked": "AIzaSySecretKey0123456789012345",
                },
                content=[
                    SimpleNamespace(text="Draft created with key AIzaSySecretKey0123456789012345")
                ],
            )
        return SimpleNamespace(
            isError=False,
            structuredContent={"deleted": True},
            content=[SimpleNamespace(text="Event removed.")],
        )

    # 3. Gmail create_draft redacts secrets & emits clickable gmail_open_draft ActionChip
    draft_res = await call_google_mcp_tool(
        fake_db,
        redis,  # type: ignore[arg-type]
        "google_gmail",
        "create_draft",
        {"to": "hr@acme.dev", "subject": "Interview", "body": "Looking forward."},
        mcp_invoker=mock_mcp_invoker,
    )
    assert draft_res["ok"] is True
    assert "AIzaSy" not in draft_res["output"]
    assert draft_res["actionChips"][0]["kind"] == "gmail_open_draft"
    assert "r-draft-987654" in draft_res["actionChips"][0]["draftUrl"]

    # 4. Calendar delete_event queues JarvisProposal without calling MCP endpoint
    del_gated = await call_google_mcp_tool(
        fake_db,
        redis,  # type: ignore[arg-type]
        "google_calendar",
        "delete_event",
        {"eventId": "evt_1", "summary": "Standup"},
        mcp_invoker=mock_mcp_invoker,
    )
    assert del_gated["requiresApproval"] is True
    assert del_gated["proposal"]["kind"] == "delete_calendar_event"
    assert len(proposals) == 1
    assert all(call[1] != "delete_event" for call in invoked_calls)

    # 5. Once approved_by_proposal=True, Calendar delete executes cleanly
    del_exec = await call_google_mcp_tool(
        fake_db,
        redis,  # type: ignore[arg-type]
        "google_calendar",
        "delete_event",
        {"eventId": "evt_1", "summary": "Standup"},
        approved_by_proposal=True,
        mcp_invoker=mock_mcp_invoker,
    )
    assert del_exec["ok"] is True
    assert any(call[1] == "delete_event" for call in invoked_calls)
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_bidirectional_google_tasks_sync_lww_and_tombstones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()
    redis = FakeRedis()
    redis.kv[GOOGLE_ACCESS_TOKEN_CACHE_KEY] = "access_tasks_ok"

    now = datetime.now(UTC)
    tasks_store: dict[str, JarvisTask] = {
        "local_new": JarvisTask(
            id="local_new",
            title="Finish M5 PRD tests",
            description="Verify Google Tasks LWW",
            status="todo",
            priority="high",
            projectTag="jarvis",
            syncStatus="pending_push",
            createdAt=now - timedelta(minutes=10),
            updatedAt=now - timedelta(minutes=5),
        ),
        "local_conflict_wins": JarvisTask(
            id="local_conflict_wins",
            title="Local Newer Title",
            status="todo",
            priority="medium",
            projectTag="personal",
            googleTaskId="gt_conflict_1",
            googleTaskListId="@default",
            syncStatus="pending_push",
            createdAt=now - timedelta(hours=2),
            updatedAt=now + timedelta(minutes=10),  # newer than remote
        ),
        "local_phone_updated": JarvisTask(
            id="local_phone_updated",
            title="Old Title",
            status="todo",
            priority="medium",
            projectTag="personal",
            googleTaskId="gt_phone_2",
            googleTaskListId="@default",
            syncStatus="synced",
            createdAt=now - timedelta(hours=2),
            updatedAt=now - timedelta(hours=1),  # older than remote
        ),
    }
    secrets_store: dict[str, ProviderSecret] = {
        "google_client_id": _enc_secret("google_client_id", "cid_1"),
        "google_client_secret": _enc_secret("google_client_secret", "csec_1"),
        "google_refresh_token": _enc_secret("google_refresh_token", "rtok_1"),
    }

    class FakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "ProviderSecret"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for val in compiled.params.values():
                    if val in secrets_store:
                        return _FakeResult(scalar=secrets_store[val])
                return _FakeResult(scalars_list=list(secrets_store.values()))
            if 'FROM "JarvisTask"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                params_vals = list(compiled.params.values())
                if "google_task_id IS NULL" in sql:
                    return _FakeResult(
                        scalars_list=[t for t in tasks_store.values() if t.googleTaskId is None]
                    )
                if "sync_status =" in sql:
                    return _FakeResult(
                        scalars_list=[
                            t for t in tasks_store.values() if t.syncStatus == "pending_push"
                        ]
                    )
                if 'WHERE "JarvisTask".google_task_id =' in sql:
                    for v in params_vals:
                        match = next((t for t in tasks_store.values() if t.googleTaskId == v), None)
                        if match:
                            return _FakeResult(scalar=match)
                    return _FakeResult(scalar=None)
                if 'WHERE "JarvisTask".id =' in sql:
                    for v in params_vals:
                        if v in tasks_store:
                            return _FakeResult(scalar=tasks_store[v])
                    return _FakeResult(scalar=None)
                return _FakeResult(scalars_list=list(tasks_store.values()))
            return _FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, JarvisTask):
                if not getattr(obj, "id", None):
                    obj.id = f"task_{len(tasks_store) + 1}"
                tasks_store[obj.id] = obj

        async def delete(self, obj: object) -> None:
            if isinstance(obj, JarvisTask) and obj.id in tasks_store:
                del tasks_store[obj.id]

        async def commit(self) -> None:
            return None

    fake_db: Any = FakeDb()
    pushed_bodies: list[tuple[str, dict[str, Any]]] = []

    def tasks_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if request.method == "POST" and url.endswith("/lists/@default/tasks"):
            body = request.read().decode("utf-8")
            import json as _json

            parsed = _json.loads(body)
            pushed_bodies.append(("POST", parsed))
            return httpx.Response(
                200,
                json={
                    "id": "gt_created_local_1",
                    "etag": '"etag_1"',
                    "updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    **parsed,
                },
            )
        if request.method == "PATCH" and "/tasks/gt_conflict_1" in url:
            import json as _json

            parsed = _json.loads(request.read().decode("utf-8"))
            pushed_bodies.append(("PATCH_CONFLICT", parsed))
            return httpx.Response(
                200,
                json={
                    "id": "gt_conflict_1",
                    "etag": '"etag_c"',
                    "updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                },
            )
        if request.method == "GET" and "/lists/@default/tasks" in url:
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "gt_conflict_1",
                            "title": "Stale Phone Title",
                            "status": "needsAction",
                            "updated": (now - timedelta(minutes=20)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                        },
                        {
                            "id": "gt_phone_2",
                            "title": "Completed on Phone",
                            "status": "completed",
                            "etag": '"etag_p2"',
                            "updated": (now - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                        },
                        {
                            "id": "gt_phone_new_3",
                            "title": "Buy groceries",
                            "notes": "Milk & fruit",
                            "status": "needsAction",
                            "etag": '"etag_p3"',
                            "updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                        },
                        {
                            "id": "gt_tombstoned_deleted",
                            "title": "Should never resurrect",
                            "status": "needsAction",
                            "updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                        },
                    ]
                },
            )
        if request.method == "DELETE":
            return httpx.Response(204)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(tasks_handler)) as client:
        # Mark tombstone first before sync
        del_res = await delete_google_task_remote(
            fake_db,
            redis,  # type: ignore[arg-type]
            "gt_tombstoned_deleted",
            http_client=client,
        )
        assert del_res["ok"] is True

        # Single real-time push test
        push_res = await push_task_to_google(
            fake_db,
            redis,  # type: ignore[arg-type]
            "local_new",
            http_client=client,
        )
        assert push_res["ok"] is True
        assert tasks_store["local_new"].googleTaskId == "gt_created_local_1"
        assert tasks_store["local_new"].syncStatus == "synced"

        # Two-way sync pull + LWW conflict resolution
        sync_res = await sync_google_tasks_two_way(
            fake_db,
            redis,  # type: ignore[arg-type]
            http_client=client,
        )
        assert sync_res["ok"] is True
        assert sync_res["created"] == 1
        assert sync_res["updated"] == 1
        assert sync_res["conflictsResolved"] == 1
        assert tasks_store["local_phone_updated"].status == "completed"
        assert tasks_store["local_phone_updated"].title == "Completed on Phone"
        assert tasks_store["local_conflict_wins"].title == "Local Newer Title"
        assert any(t.title == "Buy groceries" for t in tasks_store.values())
        assert not any(t.googleTaskId == "gt_tombstoned_deleted" for t in tasks_store.values())

    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_langgraph_and_routes_google_workspace_end_to_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    # 1. Verify dynamic namespace selector never binds irrelevant Google services
    ns_mix = _detect_google_namespaces("Create a Google Doc and Google Sheet and draft an email")
    assert set(ns_mix) == {"google_gmail", "google_docs", "google_sheets"}
    assert "google_slides" not in ns_mix
    assert "google_drive" not in ns_mix

    # 2. FastAPI routes smoke test (/api/admin/settings/google + /connect + /schedules)
    app = create_app()

    secrets_map = {
        "google_client_id": _enc_secret("google_client_id", "route_cid"),
        "google_client_secret": _enc_secret("google_client_secret", "route_csec"),
    }

    class RouteFakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "ProviderSecret"' in sql:
                if "IN" in sql:
                    return _FakeResult(scalars_list=list(secrets_map.values()))
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for val in compiled.params.values():
                    if val in secrets_map:
                        return _FakeResult(scalar=secrets_map[val])
                return _FakeResult(scalar=None)
            return _FakeResult()

        def add(self, obj: object) -> None:
            if getattr(obj, "id", None) is None:
                obj.id = "id_1"  # type: ignore[attr-defined]
            if getattr(obj, "createdAt", None) is None:
                obj.createdAt = datetime.now(UTC)  # type: ignore[attr-defined]

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    async def _override_db() -> AsyncIterator[RouteFakeDb]:
        yield RouteFakeDb()

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)

    g_status = client.get("/api/admin/settings/google")
    assert g_status.status_code == 200
    assert g_status.json()["status"]["credentialsConfigured"] is True
    assert "https://www.googleapis.com/auth/tasks" in g_status.json()["status"]["scopes"]

    g_connect = client.get("/api/admin/settings/google/connect?mode=json")
    assert g_connect.status_code == 200
    assert "gmail.modify" in g_connect.json()["authUrl"]
    assert "gmail.send" not in g_connect.json()["authUrl"]

    sched = client.get("/api/admin/schedules")
    assert sched.status_code == 200
    assert any(j["jobKey"] == "m5_google_tasks_sync" for j in sched.json()["systemJobs"])

    sync_post = client.post("/api/admin/life-os/tasks/sync")
    assert sync_post.status_code == 200
    assert sync_post.json()["skipped"] is True

    # 3. End-to-end LangGraph turn checks <= 2200 token tool slice & ActionChip propagation
    import app.agents.workflow as wf

    seen_tools_bound: list[dict[str, Any]] = []
    call_idx = 0

    async def fake_completion(
        *,
        db: object,
        redis_client: object,
        profile: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        require_write_safe: bool = False,
        surface: str = "web",
        **kwargs: Any,
    ) -> CompletionResult:
        nonlocal call_idx
        call_idx += 1
        if call_idx == 1 and tools:
            seen_tools_bound.extend(tools)
            assert require_write_safe is True
            assert estimate_tool_schema_tokens(tools) <= MAX_BOUND_TOOL_TOKENS
            return CompletionResult(
                text="",
                provider="gemini",
                model="gemini-4-hydrogen",
                tool_calls=[
                    {
                        "id": "call_draft_1",
                        "function": {
                            "name": "gmail_create_draft",
                            "arguments": '{"to": "hr@acme.dev", "subject": "Application", "body": "Hi team."}',
                        },
                    }
                ],
                input_tokens=10,
                output_tokens=15,
                latency_ms=12,
            )
        return CompletionResult(
            text="I created your Google Gmail draft.",
            provider="gemini",
            model="gemini-4-hydrogen",
            tool_calls=[],
            input_tokens=20,
            output_tokens=10,
            latency_ms=10,
        )

    async def fake_google_mcp(
        db: object,
        redis_client: object,
        ns: str,
        raw_tool: str,
        args: dict[str, Any],
        *,
        channel: str = "web",
        approved_by_proposal: bool = False,
        mcp_invoker: Any = None,
    ) -> dict[str, Any]:
        return {
            "ok": True,
            "isWrite": True,
            "namespace": ns,
            "tool": raw_tool,
            "output": "Draft saved",
            "draftUrl": "https://mail.google.com/mail/u/0/#drafts?compose=r-999",
            "actionChips": [
                {
                    "id": "gmail_open_draft:drafts?compose=r-999",
                    "kind": "gmail_open_draft",
                    "label": "Open Gmail Draft",
                    "draftUrl": "https://mail.google.com/mail/u/0/#drafts?compose=r-999",
                }
            ],
        }

    monkeypatch.setattr(wf, "run_routed_completion", fake_completion)
    monkeypatch.setattr(wf, "call_google_mcp_tool", fake_google_mcp)

    turn_res = await run_jarvis_turn(
        RouteFakeDb(),  # type: ignore[arg-type]
        None,
        "Create a Google Doc summary and draft an email to hr@acme.dev",
    )
    assert turn_res.specialist == "ops"
    assert any(fn["function"]["name"] == "gmail_create_draft" for fn in seen_tools_bound)
    assert any(fn["function"]["name"] == "docs_create_document" for fn in seen_tools_bound)
    assert not any(fn["function"]["name"].startswith("slides_") for fn in seen_tools_bound)
    assert any(c.get("kind") == "gmail_open_draft" for c in turn_res.action_chips)
    assert "google_workspace" in turn_res.mutated_domains
    get_settings.cache_clear()
