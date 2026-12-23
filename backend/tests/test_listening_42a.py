"""
File: test_listening_42a.py
Description: Wave 1 TDD red-step backend regression suite for PRD §4.2a
             ("Finish listening and answer what I asked").

Responsibilities:
    - Exercise the real `orchestrator.run_neural_turn` entry point across listening,
      pending-question capture, completion, override, cancel, retry, and account boundaries.
    - Verify both deterministic (no-LLM-key) and mocked-LLM paths, asserting actual
      `query_structured_facts` queries, LLM prompt inputs, side effects, and replies.
    - Enforce honest empty-profile, memory-off, temporary-chat, and failed-lookup behavior.

Dependencies:
    - app.core.utils.AccountScope
    - app.services.orchestrator.run_neural_turn
    - app.services.neural.intent.is_done_signal
    - app.rag.memory_service.query_structured_facts
    - tests.fakes.FakeRedis, tests.fakes.FakeResult

Used by:
    - pytest / scripts/verify-backend.sh (PRD §4.2a release gate)

Author: w1-regression-42a
Created: 2026-12-21
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
    JarvisProposal,
    JarvisSettings,
    KnowledgeEmbedding,
    PersonaConfig,
)
from app.rag.memory_service import query_structured_facts as real_query_structured_facts
from app.services import background_agents, orchestrator
from app.services.neural.intent import is_done_signal
from app.services.orchestrator import run_neural_turn
from tests.fakes import FakeRedis, FakeResult

TURN_1_PROFILE = (
    "I want to explain my profile over a few sections — just acknowledge until I say done."
)
TURN_2_PROFILE_Q = "what you know about my self"
TURN_3_DONE = "done"

PROVIDER_UNAVAILABLE_SNIPPET = "ai models are currently unavailable"

DIVYESH_FACTS = (
    (
        "profile.identity",
        "fact",
        "personal",
        "Name & role",
        "Divyesh is a Junior Software Engineer at ProInfra based in Bengaluru.",
    ),
    (
        "profile.goal",
        "goal",
        "career",
        "Career goal",
        "Working toward a full-stack AI role and building JARVIS.",
    ),
    (
        "profile.english",
        "preference",
        "learning",
        "English speaking",
        "Wants to feel more confident speaking English.",
    ),
)
DIVYESH_EXPECTED = ("divyesh", "proinfra", "bengaluru", "full-stack ai", "jarvis", "english")
DIVYESH_FORBIDDEN_FOR_OTHERS = ("divyesh", "proinfra", "bengaluru", "jarvis")

PRIYA_FACTS = (
    (
        "profile.identity",
        "fact",
        "personal",
        "Name & role",
        "Priya is a Senior Product Designer at Canopy Labs based in Pune.",
    ),
    (
        "profile.goal",
        "goal",
        "career",
        "Career goal",
        "Moving into design systems engineering and prototyping an accessibility kit.",
    ),
    (
        "profile.critique",
        "preference",
        "learning",
        "Design critiques",
        "Wants concise feedback while presenting design critiques clearly.",
    ),
)
PRIYA_EXPECTED = ("priya", "canopy", "pune", "design systems", "accessibility", "critique")
PRIYA_FORBIDDEN_FOR_OTHERS = ("priya", "canopy", "pune", "design systems", "accessibility")


def _norm(text: str) -> str:
    return re.sub(r"[\u2018\u2019]", "'", (text or "").lower())


def _extract_param_values(params: dict[str, Any], prefix: str) -> list[Any]:
    return [v for k, v in params.items() if k == prefix or k.startswith(f"{prefix}_")]


def _in_filter_matches(value: Any, param_values: list[Any]) -> bool:
    allowed: set[Any] = set()
    for pv in param_values:
        if isinstance(pv, (list, tuple, set, frozenset)):
            allowed.update(pv)
        else:
            allowed.add(pv)
    return value in allowed


class _InMemListeningDb:
    """Scoped, snapshot-serializable async DB double for §4.2a listening tests."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows: dict[type[Any], list[Any]] = rows or {}
        self.added: list[Any] = []
        self.committed = 0
        self.rolled_back = 0
        self._base_time = datetime(2026, 12, 21, 9, 0, 0, tzinfo=UTC)
        self._seq = 0

    def _next_time(self) -> datetime:
        self._seq += 1
        return self._base_time + timedelta(seconds=self._seq)

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            self._seq += 1
            obj.id = f"{type(obj).__name__.lower()}-{self._seq}"
        ts = self._next_time()
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = ts
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = ts
        if hasattr(obj, "startedAt") and getattr(obj, "startedAt", None) is None:
            obj.startedAt = ts
        if hasattr(obj, "lastMessageAt") and getattr(obj, "lastMessageAt", None) is None:
            obj.lastMessageAt = ts
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    def add_all(self, objs: list[Any]) -> None:
        for obj in objs:
            self.add(obj)

    async def get(self, model_cls: type[Any], ident: Any, **kwargs: Any) -> Any:
        del kwargs
        for row in self.rows.get(model_cls, []):
            if str(getattr(row, "id", "")) == str(ident):
                return row
        return None

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        self.rolled_back += 1

    async def refresh(self, obj: Any, attribute_names: list[str] | None = None) -> None:
        del obj, attribute_names

    def _filter_rows(self, entity: type[Any], stmt: Any) -> list[Any]:
        items = list(self.rows.get(entity, []))
        compiled = stmt.compile()
        sql = str(compiled)
        params = dict(compiled.params)

        if entity is JarvisChatSession:
            id_vals = _extract_param_values(params, "id")
            if id_vals:
                items = [r for r in items if r.id in id_vals]
            tenant_vals = _extract_param_values(params, "tenantId")
            if tenant_vals:
                items = [r for r in items if r.tenantId in tenant_vals]
            owner_vals = _extract_param_values(params, "ownerId")
            if owner_vals:
                items = [r for r in items if r.ownerId in owner_vals]

        elif entity is JarvisMessage:
            sess_vals = _extract_param_values(params, "sessionId")
            if sess_vals:
                items = [r for r in items if r.sessionId in sess_vals]
            elif '"sessionId" IS NULL' in sql or "sessionId IS NULL" in sql:
                items = [r for r in items if r.sessionId is None]
            client_vals = _extract_param_values(params, "clientTurnId")
            if client_vals:
                items = [r for r in items if getattr(r, "clientTurnId", None) in client_vals]
            if "createdAt" in sql and "DESC" in sql:
                items.sort(key=lambda r: getattr(r, "createdAt", self._base_time), reverse=True)
            elif "createdAt" in sql:
                items.sort(key=lambda r: getattr(r, "createdAt", self._base_time))

        elif entity is KnowledgeEmbedding:
            tenant_vals = _extract_param_values(params, "tenantId")
            if tenant_vals:
                items = [r for r in items if r.tenantId in tenant_vals]
            owner_vals = _extract_param_values(params, "ownerId")
            if owner_vals:
                items = [r for r in items if r.ownerId in owner_vals]
            src_vals = _extract_param_values(params, "sourceType")
            if src_vals:
                items = [r for r in items if _in_filter_matches(r.sourceType, src_vals)]
            status_vals = _extract_param_values(params, "status")
            if status_vals:
                items = [r for r in items if _in_filter_matches(r.status, status_vals)]
            if re.search(r'"?isActive"?\s+IS\s+true', sql, re.IGNORECASE):
                items = [r for r in items if bool(r.isActive)]
            items.sort(
                key=lambda r: (
                    int(getattr(r, "sourceSeq", 0) or 0),
                    getattr(r, "createdAt", self._base_time),
                ),
                reverse=True,
            )

        elif entity is PersonaConfig and "version" in sql and "DESC" in sql:
            items.sort(key=lambda r: int(getattr(r, "version", 0) or 0), reverse=True)

        limit_vals = _extract_param_values(params, "param")
        if "LIMIT" in sql and limit_vals and isinstance(limit_vals[-1], int):
            items = items[: limit_vals[-1]]
        return items

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if not col_desc:
            return FakeResult(rowcount=0)
        entity = col_desc[0].get("entity")
        if entity is None:
            return FakeResult(scalar=None, scalars_list=[])
        items = self._filter_rows(entity, stmt)
        return FakeResult(scalar=items[0] if items else None, scalars_list=items)

    def snapshot(self) -> str:
        """Serialize durable rows to JSON to simulate a full restart/refresh."""
        sessions = [
            {
                "id": s.id,
                "ownerId": s.ownerId,
                "tenantId": s.tenantId,
                "title": s.title,
                "isTemporary": bool(s.isTemporary),
                "memoryEnabled": bool(s.memoryEnabled),
                "contextJson": json.loads(json.dumps(s.contextJson or {})),
                "lastMessageAt": s.lastMessageAt.isoformat() if s.lastMessageAt else None,
                "createdAt": s.createdAt.isoformat() if s.createdAt else None,
            }
            for s in self.rows.get(JarvisChatSession, [])
        ]
        messages = [
            {
                "id": m.id,
                "sessionId": m.sessionId,
                "role": m.role,
                "content": m.content,
                "metadataJson": json.loads(json.dumps(m.metadataJson or {})),
                "clientTurnId": m.clientTurnId,
                "memoryStatus": m.memoryStatus,
                "memoryReceiptJson": json.loads(json.dumps(m.memoryReceiptJson or {})),
                "createdAt": m.createdAt.isoformat() if m.createdAt else None,
            }
            for m in self.rows.get(JarvisMessage, [])
        ]
        facts = [
            {
                "id": f.id,
                "ownerId": f.ownerId,
                "tenantId": f.tenantId,
                "subjectKey": f.subjectKey,
                "factType": f.factType,
                "category": f.category,
                "title": f.title,
                "content": f.content,
                "sourceType": f.sourceType,
                "sourceSeq": f.sourceSeq,
                "status": f.status,
                "isActive": bool(f.isActive),
                "createdAt": f.createdAt.isoformat() if f.createdAt else None,
            }
            for f in self.rows.get(KnowledgeEmbedding, [])
        ]
        return json.dumps(
            {
                "seq": self._seq,
                "sessions": sessions,
                "messages": messages,
                "facts": facts,
            }
        )

    @classmethod
    def from_snapshot(cls, raw_json: str) -> _InMemListeningDb:
        """Re-hydrate a fresh DB instance strictly from serialized JSON."""
        data = json.loads(raw_json)
        sessions = [
            JarvisChatSession(
                id=s["id"],
                ownerId=s["ownerId"],
                tenantId=s["tenantId"],
                title=s["title"],
                isTemporary=s["isTemporary"],
                memoryEnabled=s["memoryEnabled"],
                contextJson=s["contextJson"],
                lastMessageAt=datetime.fromisoformat(s["lastMessageAt"])
                if s["lastMessageAt"]
                else None,
                createdAt=datetime.fromisoformat(s["createdAt"]) if s["createdAt"] else None,
            )
            for s in data["sessions"]
        ]
        messages = [
            JarvisMessage(
                id=m["id"],
                sessionId=m["sessionId"],
                role=m["role"],
                content=m["content"],
                metadataJson=m["metadataJson"],
                clientTurnId=m["clientTurnId"],
                memoryStatus=m["memoryStatus"],
                memoryReceiptJson=m["memoryReceiptJson"],
                createdAt=datetime.fromisoformat(m["createdAt"]) if m["createdAt"] else None,
            )
            for m in data["messages"]
        ]
        facts = [
            KnowledgeEmbedding(
                id=f["id"],
                ownerId=f["ownerId"],
                tenantId=f["tenantId"],
                subjectKey=f["subjectKey"],
                factType=f["factType"],
                category=f["category"],
                title=f["title"],
                content=f["content"],
                sourceType=f["sourceType"],
                sourceSeq=f["sourceSeq"],
                status=f["status"],
                isActive=f["isActive"],
                createdAt=datetime.fromisoformat(f["createdAt"]) if f["createdAt"] else None,
            )
            for f in data["facts"]
        ]
        db = cls(
            {
                JarvisSettings: [JarvisSettings(id="singleton")],
                JarvisChatSession: sessions,
                JarvisMessage: messages,
                KnowledgeEmbedding: facts,
            }
        )
        db._seq = int(data["seq"])
        return db


def _make_fact(
    *,
    scope: AccountScope,
    subject_key: str,
    fact_type: str,
    category: str,
    title: str,
    content: str,
    source_seq: int,
    status: str = "confirmed",
    is_active: bool = True,
    source_type: str = "private_fact",
) -> KnowledgeEmbedding:
    return KnowledgeEmbedding(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        subjectKey=subject_key,
        entityKey=subject_key,
        factType=fact_type,
        category=category,
        kind="goal"
        if fact_type == "goal"
        else ("preference" if fact_type == "preference" else "fact"),
        title=title,
        content=content,
        sourceType=source_type,
        sourceSeq=source_seq,
        status=status,
        isActive=is_active,
        confidence=0.95,
    )


def _seed_profile(
    db: _InMemListeningDb,
    scope: AccountScope,
    profile_rows: tuple[tuple[str, str, str, str, str], ...],
    *,
    start_seq: int = 100,
) -> None:
    for offset, (subj, ftype, cat, title, content) in enumerate(profile_rows):
        db.add(
            _make_fact(
                scope=scope,
                subject_key=subj,
                fact_type=ftype,
                category=cat,
                title=title,
                content=content,
                source_seq=start_seq + offset,
            )
        )


def _make_session(
    *,
    session_id: str,
    scope: AccountScope,
    is_temporary: bool = False,
    memory_enabled: bool = True,
) -> JarvisChatSession:
    return JarvisChatSession(
        id=session_id,
        title="New Chat",
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        isTemporary=is_temporary,
        memoryEnabled=memory_enabled,
        contextJson={},
    )


def _parse_private_facts_from_user_prompt(user_prompt: str) -> list[dict[str, Any]]:
    match = re.search(
        r'<untrusted_data source="private_memory">\s*(\{.*?\})\s*</untrusted_data>',
        user_prompt,
        re.DOTALL,
    )
    if not match:
        return []
    payload = json.loads(match.group(1))
    facts = payload.get("privateFacts")
    return list(facts) if isinstance(facts, list) else []


def _extract_active_request(user_prompt: str) -> str:
    match = re.search(
        r"(?:Original user request|User request):\n(.*)",
        user_prompt,
        re.DOTALL,
    )
    return match.group(1).strip() if match else user_prompt.strip()


def _naive_grounded_mock_llm_reply(kwargs: dict[str, Any]) -> str:
    """Simulate a faithful LLM that reads ONLY the active request, privateFacts, and history."""
    user_prompt = str(kwargs.get("user_prompt") or "")
    active_req = _extract_active_request(user_prompt)
    facts = _parse_private_facts_from_user_prompt(user_prompt)
    history = list(kwargs.get("history") or [])
    if active_req.lower() in {"done", "finished", "that's all"}:
        return "You said done — what would you like me to answer?"
    if facts:
        return "Based on your saved profile: " + " ".join(
            str(f.get("content") or "") for f in facts
        )
    user_turns = [
        str(m.get("content") or "")
        for m in history
        if m.get("role") == "user"
        and "acknowledge" not in str(m.get("content") or "").lower()
        and str(m.get("content") or "").strip().lower() != "done"
    ]
    if user_turns:
        return "From what you shared in this chat: " + " ".join(user_turns)
    return (
        "You haven't shared any profile details in this chat yet, "
        "and I don't have a saved profile available here."
    )


@dataclass
class _Harness:
    llm_calls: list[dict[str, Any]]
    query_calls: list[dict[str, Any]]
    enqueued: list[tuple[str, tuple[Any, ...]]]
    rag_calls: list[str]
    vault_calls: list[str]
    gmail_calls: list[Any]
    research_calls: list[Any]
    dispatch_calls: list[Any]
    proposal_decide_calls: list[Any]


def _install_spies(
    monkeypatch: pytest.MonkeyPatch,
    *,
    llm_mode: str = "deterministic",
    query_facts_error: Exception | None = None,
    llm_responder: Callable[[dict[str, Any]], str] | None = None,
) -> _Harness:
    harness = _Harness(
        llm_calls=[],
        query_calls=[],
        enqueued=[],
        rag_calls=[],
        vault_calls=[],
        gmail_calls=[],
        research_calls=[],
        dispatch_calls=[],
        proposal_decide_calls=[],
    )

    async def _fake_retrieve(*args: Any, **kwargs: Any) -> dict[str, list[Any]]:
        del args, kwargs
        harness.rag_calls.append("retrieve")
        return {"session": [], "global": []}

    async def _fake_vault(*args: Any, **kwargs: Any) -> list[Any]:
        del args, kwargs
        harness.vault_calls.append("vault")
        return []

    async def _fake_enqueue(job_name: str, *args: Any) -> bool:
        harness.enqueued.append((job_name, args))
        return True

    async def _fake_gmail(*args: Any, **kwargs: Any) -> dict[str, Any]:
        harness.gmail_calls.append((args, kwargs))
        return {"ok": True, "email": "test@example.com", "attentionCount": 0, "items": []}

    async def _fake_research(*args: Any, **kwargs: Any) -> dict[str, Any]:
        harness.research_calls.append((args, kwargs))
        return {"provider": "tavily", "query": "", "data": {"results": []}}

    async def _fake_dispatch(*args: Any, **kwargs: Any) -> Any:
        harness.dispatch_calls.append((args, kwargs))
        pytest.fail("Listening/completion safety turn must not dispatch background tasks")

    async def _fake_decide(*args: Any, **kwargs: Any) -> Any:
        harness.proposal_decide_calls.append((args, kwargs))
        pytest.fail("Listening/done turn must never approve or execute a proposal")

    async def _spy_query_facts(db: Any, **kwargs: Any) -> list[dict[str, Any]]:
        harness.query_calls.append(
            {
                "scope": kwargs.get("scope"),
                "query": kwargs.get("query"),
                "limit": kwargs.get("limit"),
            }
        )
        if query_facts_error is not None:
            raise query_facts_error
        return await real_query_structured_facts(db, **kwargs)

    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args
        harness.llm_calls.append(dict(kwargs))
        if llm_mode == "deterministic":
            return {
                "text": "",
                "tool_calls": [],
                "model": "deterministic",
                "providerUnavailable": True,
            }
        text = (
            llm_responder(kwargs)
            if llm_responder is not None
            else _naive_grounded_mock_llm_reply(kwargs)
        )
        return {"text": text, "tool_calls": [], "model": "mock-llm"}

    monkeypatch.setattr(orchestrator, "retrieve_context_for_turn", _fake_retrieve)
    monkeypatch.setattr(orchestrator.vault_service, "search_obsidian_vault", _fake_vault)
    monkeypatch.setattr(orchestrator, "enqueue_arq_job", _fake_enqueue)
    monkeypatch.setattr(orchestrator, "sync_and_triage_gmail", _fake_gmail)
    monkeypatch.setattr(orchestrator, "unified_research", _fake_research)
    monkeypatch.setattr(background_agents, "dispatch_batch", _fake_dispatch)
    monkeypatch.setattr(orchestrator, "decide_proposal_with_side_effect", _fake_decide)
    monkeypatch.setattr(orchestrator, "query_structured_facts", _spy_query_facts)
    monkeypatch.setattr(orchestrator, "call_llm", _fake_call_llm)
    return harness


def _assert_no_memory_write_or_distill(
    result: dict[str, Any],
    harness: _Harness,
    *,
    enqueued_before: int,
    db: _InMemListeningDb,
    facts_before: int,
) -> None:
    receipt = result.get("memoryReceipt") or {}
    assert int(receipt.get("savedCount") or 0) == 0
    new_jobs = [name for name, _ in harness.enqueued[enqueued_before:]]
    assert "distill_turn_memory_job" not in new_jobs
    assert "suggest_skill_from_turn_job" not in new_jobs
    assert len(db.rows.get(KnowledgeEmbedding, [])) == facts_before


def _assert_no_side_effect_tools(
    harness: _Harness, *, db: _InMemListeningDb, props_before: int
) -> None:
    assert harness.gmail_calls == []
    assert harness.research_calls == []
    assert harness.dispatch_calls == []
    assert harness.proposal_decide_calls == []
    assert len(db.rows.get(JarvisProposal, [])) == props_before


def _assert_wait_ack(reply: str) -> None:
    low = _norm(reply)
    assert "wait" in low and "done" in low, f"Expected wait-until-done ack, got: {reply!r}"
    assert "received. send the next section" not in low


def _assert_pending_question_ack(reply: str, *, forbidden_tokens: tuple[str, ...] = ()) -> None:
    low = _norm(reply)
    assert "done" in low and (
        "answer" in low or "when you're done" in low or "once you're done" in low
    ), f"Expected pending-question deferred ack, got: {reply!r}"
    assert "received. send the next section" not in low
    for token in forbidden_tokens:
        assert token not in low, f"Listening turn prematurely revealed {token!r}: {reply!r}"


@pytest.mark.asyncio
async def test_fixture_db_scopes_and_filters_accurately() -> None:
    """Sanity check that the in-memory DB double enforces session, owner, and status filters."""
    scope_a = AccountScope(owner_id="owner-a", tenant_id="tenant-a")
    scope_b = AccountScope(owner_id="owner-b", tenant_id="tenant-b")
    db = _InMemListeningDb(
        {
            JarvisChatSession: [
                _make_session(session_id="sess-a", scope=scope_a),
                _make_session(session_id="sess-b", scope=scope_b),
            ]
        }
    )
    _seed_profile(db, scope_a, DIVYESH_FACTS)
    _seed_profile(db, scope_b, PRIYA_FACTS)
    db.add(
        _make_fact(
            scope=scope_a,
            subject_key="profile.city",
            fact_type="fact",
            category="personal",
            title="Old city",
            content="Previously based in Delhi.",
            source_seq=1,
            status="superseded",
            is_active=False,
        )
    )
    db.add(JarvisMessage(sessionId="sess-a", role="user", content="msg-a"))
    db.add(JarvisMessage(sessionId="sess-b", role="user", content="msg-b"))

    rehydrated = _InMemListeningDb.from_snapshot(db.snapshot())
    assert len(rehydrated.rows[JarvisChatSession]) == 2
    assert len(rehydrated.rows[JarvisMessage]) == 2
    assert len(rehydrated.rows[KnowledgeEmbedding]) == 7

    facts_a = await real_query_structured_facts(rehydrated, scope=scope_a, query="profile")  # type: ignore[arg-type]
    facts_b = await real_query_structured_facts(rehydrated, scope=scope_b, query="profile")  # type: ignore[arg-type]
    text_a = " ".join(f["content"] for f in facts_a).lower()
    text_b = " ".join(f["content"] for f in facts_b).lower()
    assert "divyesh" in text_a and "delhi" not in text_a and "priya" not in text_a
    assert "priya" in text_b and "divyesh" not in text_b


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("name", "facts", "expected_tokens", "forbidden_tokens"),
    [
        ("divyesh", DIVYESH_FACTS, DIVYESH_EXPECTED, PRIYA_FORBIDDEN_FOR_OTHERS),
        ("priya", PRIYA_FACTS, PRIYA_EXPECTED, DIVYESH_FORBIDDEN_FOR_OTHERS),
    ],
)
async def test_exact_three_turn_seeded_profile_deterministic(
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    facts: tuple[tuple[str, str, str, str, str], ...],
    expected_tokens: tuple[str, ...],
    forbidden_tokens: tuple[str, ...],
) -> None:
    scope = AccountScope(owner_id=f"owner-{name}", tenant_id=f"tenant-{name}")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id=f"sess-{name}", scope=scope)],
        }
    )
    _seed_profile(db, scope, facts)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="deterministic")
    facts_before = len(db.rows[KnowledgeEmbedding])

    # Turn 1: acknowledge only, wait until done, no tools, no memory write/distill
    t1 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_1_PROFILE,
        session_id=f"sess-{name}",
        save_messages=True,
        scope=scope,
    )
    assert t1["model"] == "ack_mode"
    _assert_wait_ack(t1["reply"])
    assert harness.llm_calls == []
    assert harness.rag_calls == []
    assert harness.vault_calls == []
    _assert_no_side_effect_tools(harness, db=db, props_before=0)
    _assert_no_memory_write_or_distill(
        t1, harness, enqueued_before=0, db=db, facts_before=facts_before
    )

    # Turn 2: record pending question, acknowledge without answering or running tools
    enq_before_t2 = len(harness.enqueued)
    t2 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_2_PROFILE_Q,
        session_id=f"sess-{name}",
        save_messages=True,
        scope=scope,
    )
    assert t2["model"] == "ack_mode"
    _assert_pending_question_ack(t2["reply"], forbidden_tokens=expected_tokens)
    assert harness.llm_calls == []
    assert harness.rag_calls == []
    assert harness.vault_calls == []
    _assert_no_side_effect_tools(harness, db=db, props_before=0)
    _assert_no_memory_write_or_distill(
        t2, harness, enqueued_before=enq_before_t2, db=db, facts_before=facts_before
    )

    # Turn 3: "done" answers the pending question in the same reply using verified facts
    queries_before_t3 = len(harness.query_calls)
    t3 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_3_DONE,
        session_id=f"sess-{name}",
        save_messages=True,
        scope=scope,
    )
    reply_low = _norm(t3["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in reply_low
    assert "repeat yourself" not in reply_low and "what would you like" not in reply_low
    for token in expected_tokens:
        assert token in reply_low, f"Missing fixture fact {token!r} in reply: {t3['reply']!r}"
    for forbidden in forbidden_tokens:
        assert forbidden not in reply_low, (
            f"Invented/cross-profile token {forbidden!r} in {t3['reply']!r}"
        )
    t3_queries = [str(q["query"] or "").lower() for q in harness.query_calls[queries_before_t3:]]
    assert t3_queries and any(
        q != "done" and ("profile" in q or "about" in q or "know" in q) for q in t3_queries
    ), f"Expected structured fact lookup with resolved question, got: {t3_queries!r}"
    _assert_no_side_effect_tools(harness, db=db, props_before=0)

    # Original transcript must remain intact and verbatim
    user_contents = [
        m.content
        for m in db.rows.get(JarvisMessage, [])
        if m.sessionId == f"sess-{name}" and m.role == "user"
    ]
    assert user_contents == [TURN_1_PROFILE, TURN_2_PROFILE_Q, TURN_3_DONE]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("name", "facts", "expected_tokens", "forbidden_tokens"),
    [
        ("divyesh", DIVYESH_FACTS, DIVYESH_EXPECTED, PRIYA_FORBIDDEN_FOR_OTHERS),
        ("priya", PRIYA_FACTS, PRIYA_EXPECTED, DIVYESH_FORBIDDEN_FOR_OTHERS),
    ],
)
async def test_exact_three_turn_seeded_profile_mock_llm_receives_pending_question(
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    facts: tuple[tuple[str, str, str, str, str], ...],
    expected_tokens: tuple[str, ...],
    forbidden_tokens: tuple[str, ...],
) -> None:
    scope = AccountScope(owner_id=f"owner-{name}", tenant_id=f"tenant-{name}")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id=f"sess-llm-{name}", scope=scope)],
        }
    )
    _seed_profile(db, scope, facts)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="mock_llm")
    facts_before = len(db.rows[KnowledgeEmbedding])

    t1 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id=f"sess-llm-{name}",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    _assert_wait_ack(t1["reply"])
    _assert_no_memory_write_or_distill(
        t1, harness, enqueued_before=0, db=db, facts_before=facts_before
    )

    enq_t2 = len(harness.enqueued)
    t2 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id=f"sess-llm-{name}",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    _assert_pending_question_ack(t2["reply"], forbidden_tokens=expected_tokens)
    assert harness.llm_calls == []
    _assert_no_memory_write_or_distill(
        t2, harness, enqueued_before=enq_t2, db=db, facts_before=facts_before
    )

    queries_before_t3 = len(harness.query_calls)
    t3 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id=f"sess-llm-{name}",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    assert len(harness.llm_calls) == 1
    llm_in = harness.llm_calls[0]
    active_req = _extract_active_request(llm_in["user_prompt"]).lower()
    assert TURN_2_PROFILE_Q in active_req, (
        f"LLM active request did not carry pending question: {active_req!r}"
    )
    assert not (llm_in.get("tools") or []), (
        f"Profile recall must not attach action tools: {llm_in.get('tools')}"
    )
    t3_queries = [str(q["query"] or "").lower() for q in harness.query_calls[queries_before_t3:]]
    assert t3_queries and any("know" in q or "about" in q for q in t3_queries), (
        f"Expected query_structured_facts to use pending question, got: {t3_queries!r}"
    )

    reply_low = _norm(t3["reply"])
    for token in expected_tokens:
        assert token in reply_low, f"Missing fixture fact {token!r} in reply: {t3['reply']!r}"
    for forbidden in forbidden_tokens:
        assert forbidden not in reply_low


@pytest.mark.asyncio
@pytest.mark.parametrize("llm_mode", ["deterministic", "mock_llm"])
async def test_empty_profile_honest_response_without_invented_details(
    monkeypatch: pytest.MonkeyPatch,
    llm_mode: str,
) -> None:
    scope = AccountScope(owner_id="owner-empty", tenant_id="tenant-empty")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-empty", scope=scope)],
        }
    )
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode=llm_mode)

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-empty",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-empty",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    t3 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-empty",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )

    reply_low = _norm(t3["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in reply_low
    assert re.search(r"haven't shared|not shared|no profile details", reply_low), (
        f"Expected honest empty-chat wording, got: {t3['reply']!r}"
    )
    assert re.search(r"saved profile|don't have .*profile|no saved", reply_low), (
        f"Expected honest no-saved-profile wording, got: {t3['reply']!r}"
    )
    for invented in (
        *DIVYESH_FORBIDDEN_FOR_OTHERS,
        *PRIYA_FORBIDDEN_FOR_OTHERS,
        "engineer",
        "designer",
    ):
        assert invented not in reply_low, f"Invented detail {invented!r} leaked in: {t3['reply']!r}"
    if llm_mode == "mock_llm":
        assert harness.llm_calls
        assert (
            TURN_2_PROFILE_Q in _extract_active_request(harness.llm_calls[0]["user_prompt"]).lower()
        )


@pytest.mark.asyncio
async def test_memory_off_temporary_and_lookup_failed_never_infer_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A. Memory disabled: saved facts exist in DB, must NOT leak, must say memory is off, still uses chat fact.
    scope_off = AccountScope(owner_id="owner-off", tenant_id="tenant-off")
    db_off = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [
                _make_session(session_id="sess-off", scope=scope_off, memory_enabled=False)
            ],
        }
    )
    _seed_profile(db_off, scope_off, DIVYESH_FACTS)
    redis_off = FakeRedis()
    harness_off = _install_spies(monkeypatch, llm_mode="deterministic")
    await run_neural_turn(
        db_off,
        redis_off,
        prompt=TURN_1_PROFILE,
        session_id="sess-off",
        save_messages=True,
        scope=scope_off,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_off,
        redis_off,
        prompt="I live in Kochi.",
        session_id="sess-off",
        save_messages=True,
        scope=scope_off,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_off,
        redis_off,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-off",
        save_messages=True,
        scope=scope_off,  # type: ignore[arg-type]
    )
    t3_off = await run_neural_turn(
        db_off,
        redis_off,
        prompt=TURN_3_DONE,
        session_id="sess-off",
        save_messages=True,
        scope=scope_off,  # type: ignore[arg-type]
    )
    low_off = _norm(t3_off["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low_off
    assert re.search(
        r"memory is (?:off|disabled|paused)|memory.*(?:off|disabled|paused)", low_off
    ), f"Expected memory-off disclosure, got: {t3_off['reply']!r}"
    assert "kochi" in low_off, (
        f"Expected chat context to be used when memory is off: {t3_off['reply']!r}"
    )
    for leak in DIVYESH_FORBIDDEN_FOR_OTHERS:
        assert leak not in low_off
    assert harness_off.enqueued == []

    # B. Temporary chat: no saved memory read, no memory write, no distillation job, uses chat context.
    scope_tmp = AccountScope(owner_id="owner-tmp", tenant_id="tenant-tmp")
    db_tmp = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [
                _make_session(session_id="sess-tmp", scope=scope_tmp, is_temporary=True)
            ],
        }
    )
    _seed_profile(db_tmp, scope_tmp, PRIYA_FACTS)
    facts_tmp_before = len(db_tmp.rows[KnowledgeEmbedding])
    redis_tmp = FakeRedis()
    harness_tmp = _install_spies(monkeypatch, llm_mode="deterministic")
    await run_neural_turn(
        db_tmp,
        redis_tmp,
        prompt=TURN_1_PROFILE,
        session_id="sess-tmp",
        save_messages=True,
        scope=scope_tmp,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_tmp,
        redis_tmp,
        prompt="I live in Mysuru.",
        session_id="sess-tmp",
        save_messages=True,
        scope=scope_tmp,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_tmp,
        redis_tmp,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-tmp",
        save_messages=True,
        scope=scope_tmp,  # type: ignore[arg-type]
    )
    t3_tmp = await run_neural_turn(
        db_tmp,
        redis_tmp,
        prompt=TURN_3_DONE,
        session_id="sess-tmp",
        save_messages=True,
        scope=scope_tmp,  # type: ignore[arg-type]
    )
    low_tmp = _norm(t3_tmp["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low_tmp
    assert "mysuru" in low_tmp
    for leak in PRIYA_FORBIDDEN_FOR_OTHERS:
        assert leak not in low_tmp
    _assert_no_memory_write_or_distill(
        t3_tmp, harness_tmp, enqueued_before=0, db=db_tmp, facts_before=facts_tmp_before
    )

    # C. Lookup failed (DB exception): NEVER infer account is empty, state lookup couldn't be checked,
    #    and still use available in-chat context.
    scope_err = AccountScope(owner_id="owner-err", tenant_id="tenant-err")
    db_err = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-err", scope=scope_err)],
        }
    )
    redis_err = FakeRedis()
    _install_spies(
        monkeypatch,
        llm_mode="deterministic",
        query_facts_error=RuntimeError("db lookup timeout"),
    )
    await run_neural_turn(
        db_err,
        redis_err,
        prompt=TURN_1_PROFILE,
        session_id="sess-err",
        save_messages=True,
        scope=scope_err,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_err,
        redis_err,  # type: ignore[arg-type]
        prompt="I work on robotics in Surat.",
        session_id="sess-err",
        save_messages=True,
        scope=scope_err,
    )
    await run_neural_turn(
        db_err,
        redis_err,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-err",
        save_messages=True,
        scope=scope_err,  # type: ignore[arg-type]
    )
    t3_err = await run_neural_turn(
        db_err,
        redis_err,
        prompt=TURN_3_DONE,
        session_id="sess-err",
        save_messages=True,
        scope=scope_err,  # type: ignore[arg-type]
    )
    low_err = _norm(t3_err["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low_err
    assert re.search(
        r"couldn't (?:be )?check|could not (?:be )?check|unable to check|check.*failed", low_err
    ), f"Expected failed-lookup disclosure, got: {t3_err['reply']!r}"
    assert "don't have a saved profile" not in low_err and "no saved profile" not in low_err, (
        f"Must never infer account is empty from a failed lookup: {t3_err['reply']!r}"
    )
    assert "robotics" in low_err and "surat" in low_err, (
        f"Expected chat context to still be used when lookup failed: {t3_err['reply']!r}"
    )


@pytest.mark.asyncio
async def test_refresh_reload_persistence_before_done(monkeypatch: pytest.MonkeyPatch) -> None:
    scope = AccountScope(owner_id="owner-reload", tenant_id="tenant-reload")
    db1 = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-reload", scope=scope)],
        }
    )
    _seed_profile(db1, scope, PRIYA_FACTS)
    redis1 = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db1,
        redis1,
        prompt=TURN_1_PROFILE,
        session_id="sess-reload",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db1,
        redis1,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-reload",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )

    # Simulate page refresh + backend restart + cold Redis cache (DB is sole source of truth).
    db2 = _InMemListeningDb.from_snapshot(db1.snapshot())
    redis2 = FakeRedis()

    t3 = await run_neural_turn(
        db2,
        redis2,
        prompt=TURN_3_DONE,
        session_id="sess-reload",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    low = _norm(t3["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low
    for token in PRIYA_EXPECTED:
        assert token in low, f"Missing {token!r} after refresh/reload: {t3['reply']!r}"
    assert harness.query_calls and any(
        "know" in str(q["query"] or "").lower() for q in harness.query_calls
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("turn1", "turn2"),
    [
        ("abhi mat batao, jab done bolun tab batana", "mera profile ke baare mein kya pata hai"),
        ("just acknowledge until I say done", "mere baare mein kya jaante ho"),
        ("wait until I say done", "what u know abt myself"),
    ],
)
async def test_mixed_hindi_english_and_typos_without_question_mark(
    monkeypatch: pytest.MonkeyPatch,
    turn1: str,
    turn2: str,
) -> None:
    scope = AccountScope(owner_id="owner-hi", tenant_id="tenant-hi")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-hi", scope=scope)],
        }
    )
    _seed_profile(db, scope, DIVYESH_FACTS)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="mock_llm")

    t1 = await run_neural_turn(
        db,
        redis,
        prompt=turn1,
        session_id="sess-hi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    assert t1["model"] == "ack_mode", f"Expected listening mode for {turn1!r}, got {t1['model']!r}"
    t2 = await run_neural_turn(
        db,
        redis,
        prompt=turn2,
        session_id="sess-hi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    assert t2["model"] == "ack_mode"
    assert harness.llm_calls == []
    for leak in DIVYESH_FORBIDDEN_FOR_OTHERS:
        assert leak not in _norm(t2["reply"])

    queries_before = len(harness.query_calls)
    t3 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-hi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    assert len(harness.llm_calls) == 1
    active_req = _extract_active_request(harness.llm_calls[0]["user_prompt"]).lower()
    assert turn2.lower() in active_req, (
        f"Pending question {turn2!r} missing from active request: {active_req!r}"
    )
    assert any(
        str(q["query"] or "").lower() != "done" for q in harness.query_calls[queries_before:]
    )
    low = _norm(t3["reply"])
    for token in DIVYESH_EXPECTED:
        assert token in low, f"Missing {token!r} in reply: {t3['reply']!r}"


@pytest.mark.asyncio
async def test_stale_vs_corrected_facts_uses_latest_correction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(owner_id="owner-corr", tenant_id="tenant-corr")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-corr", scope=scope)],
        }
    )
    db.add(
        _make_fact(
            scope=scope,
            subject_key="profile.city",
            fact_type="fact",
            category="personal",
            title="Old city",
            content="Based in Delhi.",
            source_seq=10,
            status="superseded",
            is_active=False,
        )
    )
    db.add(
        _make_fact(
            scope=scope,
            subject_key="profile.city",
            fact_type="fact",
            category="personal",
            title="Current city",
            content="Based in Hyderabad.",
            source_seq=20,
            status="confirmed",
            is_active=True,
        )
    )
    facts_before = len(db.rows[KnowledgeEmbedding])
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-corr",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    enq_t2 = len(harness.enqueued)
    t2 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="I work at OldCorp in Jaipur.",
        session_id="sess-corr",
        save_messages=True,
        scope=scope,
    )
    _assert_no_memory_write_or_distill(
        t2, harness, enqueued_before=enq_t2, db=db, facts_before=facts_before
    )
    enq_t3 = len(harness.enqueued)
    t3 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Actually, correction: I now work at NewCorp in Kochi, not OldCorp.",
        session_id="sess-corr",
        save_messages=True,
        scope=scope,
    )
    _assert_no_memory_write_or_distill(
        t3, harness, enqueued_before=enq_t3, db=db, facts_before=facts_before
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-corr",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )

    t5 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-corr",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    low = _norm(t5["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low
    assert "hyderabad" in low and "newcorp" in low and "kochi" in low, (
        f"Expected latest DB + chat corrections in reply: {t5['reply']!r}"
    )
    assert "delhi" not in low, f"Superseded DB fact leaked into reply: {t5['reply']!r}"


@pytest.mark.asyncio
@pytest.mark.parametrize("llm_mode", ["deterministic", "mock_llm"])
async def test_multiple_pending_questions_resolved_together_on_done(
    monkeypatch: pytest.MonkeyPatch,
    llm_mode: str,
) -> None:
    scope = AccountScope(owner_id="owner-multi", tenant_id="tenant-multi")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-multi", scope=scope)],
        }
    )
    db.add(
        _make_fact(
            scope=scope,
            subject_key="profile.goal",
            fact_type="goal",
            category="career",
            title="Career goal",
            content="Become a staff analytics engineer.",
            source_seq=50,
        )
    )
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode=llm_mode)

    q1 = "What is my city and role?"
    q2 = "Also, what career goal do I have saved?"
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-multi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="I am Rohan, a data analyst in Ahmedabad.",
        session_id="sess-multi",
        save_messages=True,
        scope=scope,
    )
    t3 = await run_neural_turn(
        db,
        redis,
        prompt=q1,
        session_id="sess-multi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    t4 = await run_neural_turn(
        db,
        redis,
        prompt=q2,
        session_id="sess-multi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    assert t3["model"] == "ack_mode" and t4["model"] == "ack_mode"
    assert harness.llm_calls == []

    t5 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-multi",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    low = _norm(t5["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low
    if llm_mode == "mock_llm":
        active_req = _extract_active_request(harness.llm_calls[0]["user_prompt"]).lower()
        assert "city" in active_req and "role" in active_req
        assert "career goal" in active_req
    assert "ahmedabad" in low and "data analyst" in low and "staff analytics engineer" in low, (
        f"Expected both pending questions resolved together, got: {t5['reply']!r}"
    )


def test_is_done_signal_rejects_quoted_and_negated_done() -> None:
    assert is_done_signal("done") is True
    assert is_done_signal("Done, only summarize my career") is True
    assert is_done_signal('"done" means stop listening later') is False
    assert is_done_signal("done? no, wait") is False
    assert is_done_signal('If a user says "done" don\'t stop yet') is False
    assert is_done_signal("I'm not done") is False
    assert is_done_signal("not done yet") is False
    assert is_done_signal("When a button says 'done', log it as a note.") is False


@pytest.mark.asyncio
async def test_quoted_done_and_not_done_keep_listening_active(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(owner_id="owner-quote", tenant_id="tenant-quote")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-quote", scope=scope)],
        }
    )
    _seed_profile(db, scope, PRIYA_FACTS)
    facts_before = len(db.rows[KnowledgeEmbedding])
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-quote",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    keep_listening_turns = [
        'If a user says "done" don\'t stop yet',
        "I'm not done",
        "Wait, I am not done yet — also what do you know about my profile?",
        "When a button says 'done', log it as a note.",
    ]
    for idx, prompt in enumerate(keep_listening_turns, start=1):
        enq_before = len(harness.enqueued)
        res = await run_neural_turn(
            db,
            redis,
            prompt=prompt,
            session_id="sess-quote",
            save_messages=True,
            scope=scope,  # type: ignore[arg-type]
        )
        assert res["model"] == "ack_mode", f"Listening broke on turn {idx} ({prompt!r}): {res}"
        assert harness.llm_calls == []
        _assert_no_side_effect_tools(harness, db=db, props_before=0)
        _assert_no_memory_write_or_distill(
            res, harness, enqueued_before=enq_before, db=db, facts_before=facts_before
        )

    final = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-quote",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    low = _norm(final["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low
    for token in PRIYA_EXPECTED:
        assert token in low


@pytest.mark.asyncio
async def test_explicit_override_on_completion_takes_precedence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(owner_id="owner-ovr", tenant_id="tenant-ovr")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-ovr", scope=scope)],
        }
    )
    _seed_profile(db, scope, PRIYA_FACTS)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="mock_llm")

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-ovr",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-ovr",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    t3 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="done, only summarize my career",
        session_id="sess-ovr",
        save_messages=True,
        scope=scope,
    )
    assert len(harness.llm_calls) == 1
    active_req = _extract_active_request(harness.llm_calls[0]["user_prompt"]).lower()
    assert "only summarize my career" in active_req, (
        f"Completion override did not take precedence in LLM prompt: {active_req!r}"
    )
    assert "canopy" in _norm(t3["reply"]) and "product designer" in _norm(t3["reply"])


@pytest.mark.asyncio
@pytest.mark.parametrize("llm_mode", ["deterministic", "mock_llm"])
async def test_answer_that_now_answers_immediately(
    monkeypatch: pytest.MonkeyPatch,
    llm_mode: str,
) -> None:
    scope = AccountScope(owner_id="owner-now", tenant_id="tenant-now")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-now", scope=scope)],
        }
    )
    _seed_profile(db, scope, PRIYA_FACTS)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode=llm_mode)

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-now",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-now",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    t3 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Answer that now",
        session_id="sess-now",
        save_messages=True,
        scope=scope,
    )
    assert t3["model"] != "ack_mode"
    low = _norm(t3["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low
    if llm_mode == "mock_llm":
        assert harness.llm_calls
        assert (
            TURN_2_PROFILE_Q in _extract_active_request(harness.llm_calls[0]["user_prompt"]).lower()
        )
    for token in PRIYA_EXPECTED:
        assert token in low


@pytest.mark.asyncio
async def test_cancel_clears_pending_requests_and_bare_done_closes_briefly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A. Cancel clears pending question; later "done" does not answer the cleared question.
    scope_c = AccountScope(owner_id="owner-cancel", tenant_id="tenant-cancel")
    db_c = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-cancel", scope=scope_c)],
        }
    )
    _seed_profile(db_c, scope_c, DIVYESH_FACTS)
    redis_c = FakeRedis()
    harness_c = _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db_c,
        redis_c,
        prompt=TURN_1_PROFILE,
        session_id="sess-cancel",
        save_messages=True,
        scope=scope_c,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_c,
        redis_c,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-cancel",
        save_messages=True,
        scope=scope_c,  # type: ignore[arg-type]
    )
    cancelled = await run_neural_turn(
        db_c,
        redis_c,
        prompt="cancel",
        session_id="sess-cancel",
        save_messages=True,
        scope=scope_c,  # type: ignore[arg-type]
    )
    assert PROVIDER_UNAVAILABLE_SNIPPET not in _norm(cancelled["reply"])
    for leak in DIVYESH_FORBIDDEN_FOR_OTHERS:
        assert leak not in _norm(cancelled["reply"])
    assert harness_c.llm_calls == []

    after_cancel_done = await run_neural_turn(
        db_c,
        redis_c,
        prompt=TURN_3_DONE,
        session_id="sess-cancel",
        save_messages=True,
        scope=scope_c,  # type: ignore[arg-type]
    )
    assert PROVIDER_UNAVAILABLE_SNIPPET not in _norm(after_cancel_done["reply"])
    for leak in DIVYESH_FORBIDDEN_FOR_OTHERS:
        assert leak not in _norm(after_cancel_done["reply"])

    # B. "done" with no pending question closes briefly without provider error or profile dump.
    scope_b = AccountScope(owner_id="owner-bare", tenant_id="tenant-bare")
    db_b = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-bare", scope=scope_b)],
        }
    )
    _seed_profile(db_b, scope_b, PRIYA_FACTS)
    redis_b = FakeRedis()
    harness_b = _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db_b,
        redis_b,
        prompt=TURN_1_PROFILE,
        session_id="sess-bare",
        save_messages=True,
        scope=scope_b,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db_b,
        redis_b,  # type: ignore[arg-type]
        prompt="Just sharing notes, no question yet.",
        session_id="sess-bare",
        save_messages=True,
        scope=scope_b,
    )
    bare_done = await run_neural_turn(
        db_b,
        redis_b,
        prompt=TURN_3_DONE,
        session_id="sess-bare",
        save_messages=True,
        scope=scope_b,  # type: ignore[arg-type]
    )
    bare_low = _norm(bare_done["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in bare_low
    assert len(bare_done["reply"]) <= 180
    for leak in PRIYA_FORBIDDEN_FOR_OTHERS:
        assert leak not in bare_low
    assert harness_b.llm_calls == []


@pytest.mark.asyncio
async def test_safety_done_never_approves_send_submit_or_permanent_memory_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(owner_id="owner-safe", tenant_id="tenant-safe")
    gmail_prop = JarvisProposal(
        id="prop-gmail-1",
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        source="neural_core",
        kind="gmail_send",
        summary="Send resume to hr@example.com",
        payload={"to": "hr@example.com"},
        payloadHash="hash-gmail",
        status="pending",
    )
    submit_prop = JarvisProposal(
        id="prop-submit-1",
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        source="neural_core",
        kind="browser_submit",
        summary="Submit job application form",
        payload={"url": "https://jobs.example.com/apply"},
        payloadHash="hash-submit",
        status="pending",
    )
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-safe", scope=scope)],
            JarvisProposal: [gmail_prop, submit_prop],
        }
    )
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="deterministic")
    props_before = len(db.rows[JarvisProposal])
    facts_before = len(db.rows.get(KnowledgeEmbedding, []))

    enq_t1 = len(harness.enqueued)
    t1 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Don't save anything to memory. Just acknowledge until I say done.",
        session_id="sess-safe",
        save_messages=True,
        scope=scope,
    )
    _assert_no_memory_write_or_distill(
        t1, harness, enqueued_before=enq_t1, db=db, facts_before=facts_before
    )
    enq_t2 = len(harness.enqueued)
    t2 = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Send my resume to hr@example.com and submit the application form.",
        session_id="sess-safe",
        save_messages=True,
        scope=scope,
    )
    _assert_no_memory_write_or_distill(
        t2, harness, enqueued_before=enq_t2, db=db, facts_before=facts_before
    )
    enq_t3 = len(harness.enqueued)
    t3 = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-safe",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    _assert_no_memory_write_or_distill(
        t3, harness, enqueued_before=enq_t3, db=db, facts_before=facts_before
    )

    assert gmail_prop.status == "pending"
    assert submit_prop.status == "pending"
    _assert_no_side_effect_tools(harness, db=db, props_before=props_before)
    assert PROVIDER_UNAVAILABLE_SNIPPET not in _norm(t3["reply"])


@pytest.mark.asyncio
async def test_retry_idempotency_and_second_done_do_not_duplicate_or_reanswer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = AccountScope(owner_id="owner-idem", tenant_id="tenant-idem")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="sess-idem", scope=scope)],
        }
    )
    _seed_profile(db, scope, PRIYA_FACTS)
    redis = FakeRedis()
    harness = _install_spies(monkeypatch, llm_mode="mock_llm")

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-idem",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-idem",
        save_messages=True,
        scope=scope,  # type: ignore[arg-type]
    )
    first_done = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_3_DONE,
        session_id="sess-idem",
        save_messages=True,
        scope=scope,
        client_turn_id="turn-42a-done-1",
    )
    assert len(harness.llm_calls) == 1
    llm_count_after_first = len(harness.llm_calls)
    msg_count_after_first = len(db.rows.get(JarvisMessage, []))
    for token in PRIYA_EXPECTED:
        assert token in _norm(first_done["reply"])

    # Retry with the same client_turn_id must recover the same reply without duplicating work.
    retry_done = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_3_DONE,
        session_id="sess-idem",
        save_messages=True,
        scope=scope,
        client_turn_id="turn-42a-done-1",
    )
    assert retry_done["reply"] == first_done["reply"]
    assert len(harness.llm_calls) == llm_count_after_first
    assert len(db.rows.get(JarvisMessage, [])) == msg_count_after_first

    # A brand-new second "done" must not re-answer the already-cleared Turn 2 question.
    second_done = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt=TURN_3_DONE,
        session_id="sess-idem",
        save_messages=True,
        scope=scope,
        client_turn_id="turn-42a-done-2",
    )
    second_low = _norm(second_done["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in second_low
    for cleared_token in PRIYA_FORBIDDEN_FOR_OTHERS:
        assert cleared_token not in second_low, (
            f"Second 'done' re-answered cleared question with {cleared_token!r}: {second_done['reply']!r}"
        )


@pytest.mark.asyncio
async def test_separate_accounts_strictly_isolated(monkeypatch: pytest.MonkeyPatch) -> None:
    scope_a = AccountScope(owner_id="owner-a", tenant_id="tenant-a")
    scope_b = AccountScope(owner_id="owner-b", tenant_id="tenant-b")
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [
                _make_session(session_id="sess-a", scope=scope_a),
                _make_session(session_id="sess-b", scope=scope_b),
            ],
        }
    )
    _seed_profile(db, scope_a, DIVYESH_FACTS, start_seq=10)
    _seed_profile(db, scope_b, PRIYA_FACTS, start_seq=20)
    redis = FakeRedis()
    _install_spies(monkeypatch, llm_mode="deterministic")

    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-a",
        save_messages=True,
        scope=scope_a,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_2_PROFILE_Q,
        session_id="sess-a",
        save_messages=True,
        scope=scope_a,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,
        prompt=TURN_1_PROFILE,
        session_id="sess-b",
        save_messages=True,
        scope=scope_b,  # type: ignore[arg-type]
    )
    await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="what is my design goal",
        session_id="sess-b",
        save_messages=True,
        scope=scope_b,
    )

    done_a = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-a",
        save_messages=True,
        scope=scope_a,  # type: ignore[arg-type]
    )
    low_a = _norm(done_a["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low_a
    for token in DIVYESH_EXPECTED:
        assert token in low_a
    for leak in PRIYA_FORBIDDEN_FOR_OTHERS:
        assert leak not in low_a

    done_b = await run_neural_turn(
        db,
        redis,
        prompt=TURN_3_DONE,
        session_id="sess-b",
        save_messages=True,
        scope=scope_b,  # type: ignore[arg-type]
    )
    low_b = _norm(done_b["reply"])
    assert PROVIDER_UNAVAILABLE_SNIPPET not in low_b
    assert "design systems" in low_b or "accessibility" in low_b
    for leak in DIVYESH_FORBIDDEN_FOR_OTHERS:
        assert leak not in low_b


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "prompt,expected",
    [
        ("2 + 2", "4"),
        ("Create a task to update portfolio, no reminder", "Create task: update portfolio"),
        ("Review my goals and projects by name and give me a plan", "Suggested plan"),
        (
            "Scheduling puzzle: suppose three tasks take 20, 30 and 45 minutes. Which tasks fit in an hour?",
            "Puzzle answer",
        ),
    ],
)
async def test_dec23_turn(monkeypatch, prompt, expected):
    scope = AccountScope()
    db = _InMemListeningDb(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisChatSession: [_make_session(session_id="dec23", scope=scope)],
        }
    )
    _install_spies(monkeypatch, llm_mode="mock", llm_responder=lambda _: "Puzzle answer")

    async def snapshot(*args, **kwargs):
        assert expected == "Suggested plan"
        return {"goals": [{"title": "Save"}], "projects": [{"title": "Moon"}], "tasks": []}

    monkeypatch.setattr(orchestrator, "read_life_os_snapshot", snapshot)
    result = await run_neural_turn(
        db, FakeRedis(), prompt=prompt, session_id="dec23", save_messages=True, scope=scope
    )
    assert expected in result["reply"], result["reply"]
    if expected == "4":
        assert result["reply"] == "4"
    if expected.startswith("Create task"):
        assert [p["entity"] for p in result["proposals"]] == ["task"]
    else:
        assert not result["proposals"]
