"""Tests for JARVIS v12 Milestone M2: Universal Approval Engine & Live Voice Transcript."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import unquote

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


@pytest.mark.asyncio
async def test_decide_approval_idempotency_lock_cleanup_and_modify() -> None:
    from app.db.models.jarvis import JarvisProposal
    from app.db.models.life_os import FinanceEntry
    from app.services.approval_engine import (
        APPROVAL_EVENTS_CHANNEL,
        approval_lock_key,
        decide_approval,
    )

    prop = JarvisProposal(
        id="prop_fin_1",
        source="voice",
        kind="log_expense",
        summary="Log expense ₹250 (food): Coffee",
        payload={
            "entryType": "expense",
            "amountRupees": 250,
            "category": "food",
            "description": "Coffee",
        },
        payloadHash="hash_1",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )
    bad_prop = JarvisProposal(
        id="prop_fail_1",
        source="web",
        kind="browser_apply_submit",
        summary="Submit missing session",
        payload={"sessionId": "missing_sid"},
        payloadHash="hash_2",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )

    added_entries: list[FinanceEntry] = []

    class ApprovalFakeDb:
        def __init__(self) -> None:
            self.props = {"prop_fin_1": prop, "prop_fail_1": bad_prop}

        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisProposal"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if isinstance(v, str) and v in self.props:
                        return FakeResult(scalar=self.props[v])
            return FakeResult(scalar=None)

        def add(self, obj: object) -> None:
            if isinstance(obj, FinanceEntry):
                added_entries.append(obj)

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

    fake_db: Any = ApprovalFakeDb()
    redis = FakeRedis()

    # 1. Pre-commit domain failure releases lock so user can retry immediately
    with pytest.raises(ValueError, match="BrowserSession not found"):
        await decide_approval(fake_db, redis, "prop_fail_1", "approve", channel="web")  # type: ignore[arg-type]
    assert approval_lock_key("prop_fail_1") not in redis.kv

    # 2. Modify + Approve merges modifiedPayload, writes FinanceEntry once, publishes pub/sub
    res1 = await decide_approval(
        fake_db,
        redis,  # type: ignore[arg-type]
        "prop_fin_1",
        "modify",
        modified_payload={"description": "Espresso"},
        channel="voice",
    )
    assert res1["ok"] is True
    assert res1["deduped"] is False
    assert prop.status == "approved"
    assert len(added_entries) == 1
    assert added_entries[0].description == "Espresso"
    assert any(ch == APPROVAL_EVENTS_CHANNEL for ch, _ in redis.published)

    # 3. Duplicate tap hits 60s idempotency lock without double-executing
    res2 = await decide_approval(fake_db, redis, "prop_fin_1", "approve", channel="web")  # type: ignore[arg-type]
    assert res2["ok"] is True
    assert res2["deduped"] is True
    assert len(added_entries) == 1


@pytest.mark.asyncio
async def test_voice_1_pending_guard_and_voice_turn_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.agents.workflow import run_jarvis_turn
    from app.db.models.jarvis import JarvisMessage, JarvisProposal, JarvisSettings
    from app.db.session import get_db_session
    from app.main import create_app

    p1 = JarvisProposal(
        id="prop_v_1",
        source="voice",
        kind="log_expense",
        summary="Log ₹100 tea",
        payload={"entryType": "expense", "amountRupees": 100, "category": "food"},
        payloadHash="hv1",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=12),
    )
    p2 = JarvisProposal(
        id="prop_v_2",
        source="chat",
        kind="log_loan_payment",
        summary="Pay ₹15,000 education loan",
        payload={"entryType": "loan_payment", "amountRupees": 15000, "category": "loan"},
        payloadHash="hv2",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=12),
    )
    pending_list = [p1, p2]
    saved_msgs: list[JarvisMessage] = []

    class VoiceFakeDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisSettings"' in sql:
                return FakeResult(scalar=JarvisSettings(id="default", assistantName="JARVIS"))
            if 'FROM "JarvisProposal"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if isinstance(v, str) and v in ("prop_v_1", "prop_v_2"):
                        return FakeResult(scalar=next(p for p in pending_list if p.id == v))
                return FakeResult(scalars_list=[p for p in pending_list if p.status == "pending"])
            return FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, JarvisMessage):
                obj.id = f"vmsg_{len(saved_msgs) + 1}"
                obj.createdAt = datetime.now(UTC)
                saved_msgs.append(obj)

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    fake_db: Any = VoiceFakeDb()
    redis = FakeRedis()

    # 1. Multiple pending proposals -> strict guard refuses to guess
    ambig_turn = await run_jarvis_turn(
        fake_db, redis, "yes approve", channel="voice", voice_mode=True
    )  # type: ignore[arg-type]
    assert "pending approvals" in ambig_turn.reply.lower()
    assert p1.status == "pending"
    assert p2.status == "pending"
    assert saved_msgs[-1].metadataJson is not None
    assert saved_msgs[-1].metadataJson.get("viaVoice") is True

    # 2. Exactly 1 pending proposal -> resolves cleanly via decide_approval()
    p2.status = "rejected"
    single_turn = await run_jarvis_turn(fake_db, redis, "yes", channel="voice", voice_mode=True)  # type: ignore[arg-type]
    assert "Approved:" in single_turn.reply
    assert p1.status == "approved"

    # 3. POST /api/jarvis/voice-turn emits URI-encoded X-Jarvis-Execution-Steps & X-Jarvis-Created-Proposal
    import app.api.jarvis as jarvis_api
    from app.agents.workflow import TurnResult

    async def fake_voice_turn(*args: object, **kwargs: object) -> TurnResult:
        return TurnResult(
            reply="Created a proposal to pay ₹15,000.",
            assistant_message_id="msg_v_99",
            specialist="finance",
            mutated_domains=["proposals"],
            created_proposals=[
                {
                    "id": "prop_new_1",
                    "source": "voice",
                    "kind": "log_loan_payment",
                    "summary": "Pay ₹15,000 toward education loan",
                    "payload": {"amountRupees": 15000},
                    "status": "pending",
                    "expiresAt": datetime.now(UTC).isoformat(),
                }
            ],
            execution_trace={
                "steps": [
                    {
                        "stepId": "step_1",
                        "phase": "thinking",
                        "title": "Understood ₹15,000 loan payment",
                        "status": "ok",
                        "latencyMs": 45,
                    }
                ],
                "totalLatencyMs": 45,
            },
        )

    async def fake_tts(*args: object, **kwargs: object) -> tuple[bytes, str, int]:
        return b"FAKE_MP3", "edge", 12

    monkeypatch.setattr(jarvis_api, "run_jarvis_turn", fake_voice_turn)
    monkeypatch.setattr(jarvis_api, "synthesize_speech_mp3", fake_tts)

    app = create_app()
    app.state.redis = redis

    async def _override_db() -> AsyncIterator[Any]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    client = _make_auth_client(app, monkeypatch)

    resp = client.post("/api/jarvis/voice-turn", json={"transcript": "Pay 15000 toward my loan"})
    assert resp.status_code == 200
    assert resp.headers.get("X-Jarvis-Proposals-Changed") == "true"
    steps = json.loads(unquote(resp.headers["X-Jarvis-Execution-Steps"]))
    assert steps[0]["title"] == "Understood ₹15,000 loan payment"
    created_prop = json.loads(unquote(resp.headers["X-Jarvis-Created-Proposal"]))
    assert created_prop["id"] == "prop_new_1"


@pytest.mark.asyncio
async def test_approval_decide_endpoint_and_telegram_delegation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.api.jarvis as jarvis_api
    import app.core.utils as core_utils
    from app.db.models.jarvis import JarvisProposal
    from app.db.models.life_os import JarvisTask
    from app.db.session import get_db_session
    from app.main import create_app
    from app.services.approval_engine import APPROVAL_EVENTS_CHANNEL

    prop_http = JarvisProposal(
        id="prop_http_1",
        source="chat",
        kind="create_task",
        summary="Create task: Ship M2",
        payload={"title": "Ship M2", "priority": "high"},
        payloadHash="hh1",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=12),
    )
    prop_tg = JarvisProposal(
        id="prop_tg_1",
        source="telegram",
        kind="create_task",
        summary="Create task: Review PR",
        payload={"title": "Review PR", "priority": "normal"},
        payloadHash="ht1",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=12),
    )
    props = {prop_http.id: prop_http, prop_tg.id: prop_tg}
    created_tasks: list[JarvisTask] = []

    class EndpointFakeDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisProposal"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if isinstance(v, str) and v in props:
                        return FakeResult(scalar=props[v])
            return FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, JarvisTask):
                created_tasks.append(obj)

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

    fake_db: Any = EndpointFakeDb()
    redis = FakeRedis()

    app = create_app()
    app.state.redis = redis

    async def _override_db() -> AsyncIterator[Any]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    client = _make_auth_client(app, monkeypatch)
    monkeypatch.setattr(core_utils, "enqueue_arq_job", _noop_async)

    resp = client.post(
        "/api/jarvis/approvals/prop_http_1/decide",
        json={"decision": "approve", "channel": "web"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["proposal"]["status"] == "approved"
    assert prop_http.status == "approved"
    assert any(t.title == "Ship M2" for t in created_tasks)

    # Telegram callback_query prop:approve:<id> delegates to decide_approval()
    monkeypatch.setattr(jarvis_api, "resolve_secret", lambda *a, **kw: _noop_async_str(""))

    tg_resp = client.post(
        "/api/telegram/webhook",
        json={
            "callback_query": {
                "id": "cb_1",
                "from": {"id": 999},
                "message": {"chat": {"id": 999}},
                "data": "prop:approve:prop_tg_1",
            }
        },
    )
    assert tg_resp.status_code == 200
    assert prop_tg.status == "approved"
    assert len([ch for ch, _ in redis.published if ch == APPROVAL_EVENTS_CHANNEL]) == 2


async def _noop_async(*args: object, **kwargs: object) -> None:
    return None


async def _noop_async_str(val: str) -> str:
    return val


@pytest.mark.asyncio
async def test_approval_stream_publishes_and_unsubscribes_on_disconnect() -> None:
    from types import SimpleNamespace

    from app.api.life_os import stream_approval_events
    from app.services.approval_engine import APPROVAL_EVENTS_CHANNEL

    redis = FakeRedis()
    checks = 0

    class FakeRequest:
        app = SimpleNamespace(state=SimpleNamespace(redis=redis))

        async def is_disconnected(self) -> bool:
            nonlocal checks
            checks += 1
            return checks > 1

    response = await stream_approval_events(
        request=FakeRequest(),  # type: ignore[arg-type]
        _={"sub": "admin"},  # type: ignore[arg-type]
    )
    gen = response.body_iterator

    # Wait briefly for generator to subscribe, then publish an approval_decided event
    first_chunk = await gen.__anext__()
    assert "event: connected" in str(first_chunk)
    assert len(redis.channels.get(APPROVAL_EVENTS_CHANNEL, [])) == 1

    await redis.publish(
        APPROVAL_EVENTS_CHANNEL,
        json.dumps({"id": "prop_stream_1", "status": "approved", "channel": "telegram"}),
    )
    event_chunk = await gen.__anext__()
    assert "event: approval_decided" in str(event_chunk)
    assert "prop_stream_1" in str(event_chunk)

    # Next iteration hits is_disconnected() -> True and cleans up pub/sub in finally
    remaining = [chunk async for chunk in gen]
    assert remaining == []
    assert redis.channels.get(APPROVAL_EVENTS_CHANNEL, []) == []
