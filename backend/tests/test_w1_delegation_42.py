"""
File: test_w1_delegation_42.py
Description: Wave 1 tests for PRD §1/§4.2 conversation & delegation invariants,
             listening post-commit safety, scoped chats.py endpoints, and per-language
             EN/HI/GU/mixed intent eval reporting (§6).

Responsibilities:
    - Verify "Stop the search" stays separate from the English practice session.
    - Verify "Don't apply" survives amendments and provider failover.
    - Verify "Remote only" remains task-local unless explicitly saved.
    - Verify ListeningState survives pre-commit failures without dropping pending questions.
    - Verify temporary chats do not cache listening state in Redis.
    - Verify chats.py listening endpoints enforce `(tenant_id, owner_id)` scope.
    - Verify and report per-language intent & listening accuracy (EN, HI, GU, mixed).

Dependencies:
    - app.core.utils.AccountScope
    - app.services.neural.intent
    - app.services.neural.listening
    - app.services.neural.turn_decision
    - app.services.orchestrator
    - app.api.jarvis_routes.chats
    - tests.fakes.FakeRedis

Used by:
    - pytest / scripts/verify-backend.sh

Author: w1-listening
Created: 2026-12-21
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.jarvis_routes import chats as chats_route
from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisChatSession, JarvisMessage, JarvisSettings
from app.services import background_agents, orchestrator
from app.services.neural.intent import (
    classify_turn_intent,
    is_ack_only_request,
    is_cancel_listening_signal,
    is_done_signal,
    is_stop_search_signal,
)
from app.services.neural.listening import (
    ListeningSession,
    detect_listening_event,
    read_memory_facts,
)
from app.services.neural.turn_decision import analyze_turn_request
from app.services.orchestrator import run_neural_turn
from tests.fakes import FakeRedis, FakeResult


class _MiniSessionDb:
    """Minimal async DB double for delegation, post-commit safety, and chats route tests."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.seq = 0

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            self.seq += 1
            obj.id = f"{type(obj).__name__.lower()}-{self.seq}"
        now = datetime.now(UTC)
        for col in ("createdAt", "updatedAt", "startedAt", "lastMessageAt"):
            if hasattr(obj, col) and getattr(obj, col, None) is None:
                setattr(obj, col, now)
        self.rows.setdefault(type(obj), []).append(obj)

    async def get(self, model_cls: type[Any], ident: Any, **kwargs: Any) -> Any:
        del kwargs
        for row in self.rows.get(model_cls, []):
            if str(getattr(row, "id", "")) == str(ident):
                return row
        return None

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def rollback(self) -> None:
        return None

    async def refresh(self, obj: Any, attribute_names: list[str] | None = None) -> None:
        del obj, attribute_names

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if not col_desc:
            return FakeResult(rowcount=0)
        entity = col_desc[0].get("entity")
        items = list(self.rows.get(entity, []))
        compiled = stmt.compile()
        p = dict(compiled.params)
        if entity is JarvisChatSession:
            for key, attr in (("id", "id"), ("tenantId", "tenantId"), ("ownerId", "ownerId")):
                vals = [v for k, v in p.items() if k == key or k.startswith(f"{key}_")]
                if vals:
                    items = [r for r in items if getattr(r, attr) in vals]
        elif entity is JarvisMessage:
            sess_vals = [v for k, v in p.items() if k == "sessionId" or k.startswith("sessionId_")]
            if sess_vals:
                items = [r for r in items if r.sessionId in sess_vals]
            ct_vals = [
                v for k, v in p.items() if k == "clientTurnId" or k.startswith("clientTurnId_")
            ]
            if ct_vals:
                items = [r for r in items if getattr(r, "clientTurnId", None) in ct_vals]
        return FakeResult(scalar=items[0] if items else None, scalars_list=items)


def test_stop_search_stays_separate_from_listening_and_english_session() -> None:
    assert is_stop_search_signal("Stop the search") is True
    assert is_cancel_listening_signal("Stop the search") is False
    assert is_cancel_listening_signal("cancel") is True

    decision = analyze_turn_request("Stop the search")
    assert decision.is_stop_search is True
    assert decision.primary_intent == "task_control"
    assert decision.routing_reason == "stop_search_only"
    assert decision.selected_tools == ()


@pytest.mark.asyncio
async def test_stop_search_cancels_active_job_scout_only(monkeypatch: pytest.MonkeyPatch) -> None:
    scope = AccountScope(tenant_id="t1", owner_id="u1")
    sess = JarvisChatSession(
        id="s-eng",
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        title="English practice",
        contextJson={"activeResearchArtifactId": "job-scout-1", "languagePref": "en"},
    )
    db = _MiniSessionDb(
        {JarvisSettings: [JarvisSettings(id="singleton")], JarvisChatSession: [sess]}
    )
    redis = FakeRedis()
    cancel_mock = AsyncMock(return_value={"cancelledIds": ["job-scout-1"]})
    monkeypatch.setattr(background_agents, "cancel_background_task", cancel_mock)

    res = await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="Stop the search",
        session_id="s-eng",
        save_messages=True,
        scope=scope,
    )
    cancel_mock.assert_awaited_once_with(db, "job-scout-1", scope=scope)
    assert res["cancelledTaskIds"] == ["job-scout-1"]
    assert "continue our current session" in res["reply"].lower()


def test_remote_only_task_local_and_dont_apply_survives_failover() -> None:
    initial = {
        "limit": 5,
        "stack": "fastapi",
        "location": "Bengaluru",
        "minSalaryInr": 50000,
        "salaryPeriod": "monthly",
        "noApply": True,
    }
    local_amend = analyze_turn_request(
        "Actually, remote roles only. Keep the salary filter.",
        active_job_constraints=initial,
    )
    assert local_amend.is_constraint_update is True
    assert local_amend.constraint_scope == "task_local"
    assert local_amend.constraints["remoteOnly"] is True
    assert local_amend.constraints["minSalaryInr"] == 50000
    assert local_amend.constraints["noApply"] is True
    assert "no_apply" in local_amend.prohibitions

    durable_amend = analyze_turn_request(
        "Always remote roles only. Save this preference.",
        active_job_constraints=initial,
    )
    assert durable_amend.constraint_scope == "durable"

    # Simulated provider failover turn carrying prohibitions forward.
    failover_decision = analyze_turn_request(
        "Open https://jobs.example.com/apply for the FastAPI role",
        active_job_constraints=local_amend.constraints,
        carried_prohibitions=("no_apply",),
    )
    assert "no_apply" in failover_decision.prohibitions
    assert "browser_open_or_apply" not in failover_decision.selected_tools


@pytest.mark.asyncio
async def test_listening_preserves_pending_questions_on_precommit_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(tenant_id="t-fail", owner_id="u-fail")
    sess = JarvisChatSession(
        id="s-fail", tenantId=scope.tenant_id, ownerId=scope.owner_id, title="New Chat"
    )
    db = _MiniSessionDb(
        {JarvisSettings: [JarvisSettings(id="singleton")], JarvisChatSession: [sess]}
    )
    redis = FakeRedis()

    async def _no_rag(*args: Any, **kwargs: Any) -> dict[str, list[Any]]:
        del args, kwargs
        return {"session": [], "global": []}

    async def _no_vault(*args: Any, **kwargs: Any) -> list[Any]:
        del args, kwargs
        return []

    async def _boom_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        raise RuntimeError("transient provider crash")

    monkeypatch.setattr(orchestrator, "retrieve_context_for_turn", _no_rag)
    monkeypatch.setattr(orchestrator.vault_service, "search_obsidian_vault", _no_vault)
    monkeypatch.setattr(orchestrator, "call_llm", _boom_llm)

    await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="Just acknowledge until I say done.",
        session_id="s-fail",
        save_messages=True,
        scope=scope,
    )
    await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="what you know about my self",
        session_id="s-fail",
        save_messages=True,
        scope=scope,
    )
    with pytest.raises(RuntimeError, match="transient provider crash"):
        await run_neural_turn(
            db,  # type: ignore[arg-type]
            redis,  # type: ignore[arg-type]
            prompt="done",
            session_id="s-fail",
            save_messages=True,
            scope=scope,
        )

    mgr = ListeningSession(db, redis, scope=scope, session_id="s-fail")  # type: ignore[arg-type]
    state = await mgr.load()
    assert state.active is True
    assert len(state.pending_questions) == 1
    assert state.pending_questions[0].text == "what you know about my self"


@pytest.mark.asyncio
async def test_temporary_chat_does_not_cache_listening_state_in_redis() -> None:
    scope = AccountScope(tenant_id="t-tmp", owner_id="u-tmp")
    sess = JarvisChatSession(
        id="s-tmp",
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        isTemporary=True,
        memoryEnabled=False,
    )
    db = _MiniSessionDb({JarvisChatSession: [sess]})
    redis = FakeRedis()
    mgr = ListeningSession(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        scope=scope,
        session_id="s-tmp",
        is_temporary=True,
        memory_enabled=False,
    )
    st = mgr.apply_start(
        await mgr.load(),
        prompt="Just acknowledge until I say done.",
        message_id="m1",
        event=detect_listening_event("Just acknowledge until I say done.", active=False),
    )
    await mgr.save(st, commit=True)
    assert redis.kv == {}

    lookup = await read_memory_facts(
        AsyncMock(side_effect=AssertionError("must not read DB when temp")),
        db,  # type: ignore[arg-type]
        scope=scope,
        query="profile",
        memory_enabled=True,
        is_temporary=True,
    )
    assert lookup.status == "disabled"


@pytest.mark.asyncio
async def test_chats_listening_endpoints_are_strictly_scoped() -> None:
    scope_a = AccountScope(tenant_id="t-a", owner_id="owner-a")
    admin_a = SimpleNamespace(tenant_id=scope_a.tenant_id, sub=scope_a.owner_id, role="member")
    admin_b = SimpleNamespace(tenant_id="t-b", sub="owner-b", role="member")
    now = datetime.now(UTC)
    sess = JarvisChatSession(
        id="sess-scoped-1",
        tenantId=scope_a.tenant_id,
        ownerId=scope_a.owner_id,
        title="Listening test",
        lastMessageAt=now,
        createdAt=now,
        listeningStateJson={
            "version": 1,
            "active": True,
            "status": "listening",
            "pendingQuestions": [
                {
                    "id": "q1",
                    "messageId": "m2",
                    "text": "who am i",
                    "createdAt": "2026-12-21T00:00:00+00:00",
                }
            ],
            "constraints": ["no_write"],
            "privacyLimits": ["no_memory_write"],
            "actionLimits": ["no_write"],
        },
    )
    db = _MiniSessionDb({JarvisChatSession: [sess]})
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(redis=FakeRedis())))

    serialized = chats_route._serialize_session(sess, 2)
    assert serialized["listeningState"]["active"] is True
    assert serialized["listeningState"]["pendingCount"] == 1

    with pytest.raises(HTTPException) as exc_info:
        await chats_route.cancel_listening_session("sess-scoped-1", req, admin_b, db)  # type: ignore[arg-type]
    assert exc_info.value.status_code == 404

    out = await chats_route.cancel_listening_session("sess-scoped-1", req, admin_a, db)  # type: ignore[arg-type]
    assert out["ok"] is True
    assert out["listeningState"]["active"] is False
    assert out["listeningState"]["pendingCount"] == 0


def test_multilingual_per_language_eval_report() -> None:
    """Report per-language accuracy separately across EN, HI, GU, and mixed prompts (§6)."""
    cases: dict[str, list[tuple[str, bool]]] = {
        "en": [
            (
                "what you know about my self",
                classify_turn_intent("what you know about my self") == "recall",
            ),
            ("what u know abt myself", classify_turn_intent("what u know abt myself") == "recall"),
            (
                "Done, only summarize my career",
                is_done_signal("Done, only summarize my career") is True,
            ),
            (
                '"done" means stop listening later',
                is_done_signal('"done" means stop listening later') is False,
            ),
            ("I'm not done", is_done_signal("I'm not done") is False),
        ],
        "hi": [
            (
                "abhi mat batao, jab done bolun tab batana",
                is_ack_only_request("abhi mat batao, jab done bolun tab batana") is True,
            ),
            (
                "mera profile ke baare mein kya pata hai",
                classify_turn_intent("mera profile ke baare mein kya pata hai") == "recall",
            ),
            (
                "mere baare mein kya jaante ho",
                classify_turn_intent("mere baare mein kya jaante ho") == "recall",
            ),
        ],
        "gu": [
            (
                "done kahu tyare jawab aapo",
                is_ack_only_request("done kahu tyare jawab aapo") is True,
            ),
            (
                "mara vishe shu khabar chhe",
                classify_turn_intent("mara vishe shu khabar chhe") == "recall",
            ),
            ("maru profile batao", classify_turn_intent("maru profile batao") == "recall"),
        ],
        "mixed": [
            (
                "wait until I say done, mere baare mein baad mein batana",
                is_ack_only_request("wait until I say done, mere baare mein baad mein batana")
                is True,
            ),
            (
                "Done, abhi sirf summarize my career",
                is_done_signal("Done, abhi sirf summarize my career") is True,
            ),
            (
                "Stop the search",
                is_stop_search_signal("Stop the search") is True
                and is_cancel_listening_signal("Stop the search") is False,
            ),
        ],
    }
    for lang, items in cases.items():
        passed = sum(1 for _, ok in items if ok)
        total = len(items)
        failed = [label for label, ok in items if not ok]
        assert passed == total, f"Language {lang} eval {passed}/{total} failed: {failed}"
