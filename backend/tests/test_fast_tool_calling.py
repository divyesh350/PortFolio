"""Tests for fast tool calling: pre-router, approval preservation, tool slices, caches, and ARQ offload."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.db.models.jarvis import JarvisMessage, JarvisProposal, JarvisSettings, PersonaConfig
from app.db.models.life_os import FinanceEntry, HabitLog, JarvisTask, Reminder
from app.services import orchestrator
from app.services.life_os_crud import (
    invalidate_life_os_snapshot_cache,
    read_life_os_snapshot,
)
from app.services.llm_router import _format_model_ref, call_llm, select_candidate_models
from app.services.orchestrator import (
    _TOOL_DECLARATIONS,
    _execute_tool_call,
    _project_tool_result,
    decide_proposal_with_side_effect,
    run_neural_turn,
    select_tools_for_agents,
)
from app.services.telemetry_bus import LIVE_EVENTS_CHANNEL, start_run
from tests.fakes import FakeRedis, FakeResult


class _InMemOrchSession:
    """Minimal async DB double supporting orchestrator, proposal, and Life OS queries."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.added: list[Any] = []
        self.committed = 0

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        if hasattr(obj, "startedAt") and getattr(obj, "startedAt", None) is None:
            obj.startedAt = datetime.now(UTC)
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def get(self, model_cls: type[Any], ident: str) -> Any:
        for row in self.rows.get(model_cls, []):
            if getattr(row, "id", None) == ident:
                return row
        return None

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        return None

    async def refresh(self, obj: Any, attribute_names: list[str] | None = None) -> None:
        del obj, attribute_names
        return None

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            entity = col_desc[0].get("entity")
            items = list(self.rows.get(entity, []))
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        return FakeResult(scalar=None, scalars_list=[])


def _patch_no_rag(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    rag_calls: list[str] = []

    async def _fake_retrieve(*args: Any, **kwargs: Any) -> dict[str, list[Any]]:
        del args, kwargs
        rag_calls.append("retrieve")
        return {"session": [], "global": []}

    async def _fake_vault(*args: Any, **kwargs: Any) -> list[Any]:
        del args, kwargs
        rag_calls.append("vault")
        return []

    monkeypatch.setattr(orchestrator, "retrieve_context_for_turn", _fake_retrieve)
    monkeypatch.setattr(orchestrator.vault_service, "search_obsidian_vault", _fake_vault)
    return rag_calls


def _patch_enqueue(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, tuple[Any, ...]]]:
    enqueued: list[tuple[str, tuple[Any, ...]]] = []

    async def _fake_enqueue(job_name: str, *args: Any) -> bool:
        enqueued.append((job_name, args))
        return True

    monkeypatch.setattr(orchestrator, "enqueue_arq_job", _fake_enqueue)
    return enqueued


def test_tool_slices_by_agent_and_dropped_research_schemas() -> None:
    all_names = {t["function"]["name"] for t in _TOOL_DECLARATIONS}
    for dropped in (
        "web_search",
        "search_news",
        "scrape_website",
        "find_businesses_without_website",
    ):
        assert dropped not in all_names

    assert [t["function"]["name"] for t in select_tools_for_agents(["life_os"])] == [
        "life_os_read",
        "propose_crud",
    ]
    assert [t["function"]["name"] for t in select_tools_for_agents(["research"])] == [
        "research",
        "obsidian_save_note",
    ]
    assert [t["function"]["name"] for t in select_tools_for_agents(["gmail"])] == [
        "gmail_check_attention",
        "gmail_propose_send",
    ]
    assert [t["function"]["name"] for t in select_tools_for_agents(["browser"])] == [
        "browser_open_or_apply",
    ]

    mixed = select_tools_for_agents(["life_os", "research", "gmail", "browser", "obsidian"])
    assert len(mixed) <= 8


@pytest.mark.asyncio
async def test_pre_router_expense_reminder_habit_task_preserve_approval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rag_calls = _patch_no_rag(monkeypatch)
    enqueued = _patch_enqueue(monkeypatch)
    llm_calls: list[Any] = []

    async def _fail_if_called(*args: Any, **kwargs: Any) -> dict[str, Any]:
        llm_calls.append((args, kwargs))
        return {"text": "unexpected", "tool_calls": [], "model": "mock"}

    monkeypatch.setattr(orchestrator, "call_llm", _fail_if_called)

    cases = [
        ("Log ₹450 lunch", "finance_crud", FinanceEntry),
        ("Remind me to renew passport", "life_os_crud", Reminder),
        ("Log my gym habit", "life_os_crud", HabitLog),
        ("Add task review fast tool calling PR", "life_os_crud", JarvisTask),
    ]

    for prompt, expected_kind, entity_cls in cases:
        db = _InMemOrchSession({JarvisSettings: [JarvisSettings(id="singleton")]})
        redis = FakeRedis()
        res = await run_neural_turn(db, redis, prompt=prompt, save_messages=True)  # type: ignore[arg-type]

        assert res["model"] == "pre_router"
        assert len(res["proposals"]) == 1
        assert res["proposals"][0]["kind"] == expected_kind
        assert res["proposals"][0]["status"] == "pending"
        assert "Queued approval proposal" in res["reply"]
        # Entity must NOT be written directly before approval
        assert len(db.rows.get(entity_cls, [])) == 0
        assert len(db.rows.get(JarvisProposal, [])) == 1

    assert llm_calls == []
    assert rag_calls == []
    # Memory distillation was enqueued off-path rather than awaited inline
    assert sum(1 for name, _ in enqueued if name == "distill_turn_memory_job") == len(cases)


@pytest.mark.asyncio
async def test_pre_router_status_read_gmail_and_research_skip_llm_and_emit_tokens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rag_calls = _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)
    llm_calls: list[Any] = []

    async def _fail_if_called(*args: Any, **kwargs: Any) -> dict[str, Any]:
        llm_calls.append((args, kwargs))
        return {"text": "unexpected", "tool_calls": [], "model": "mock"}

    async def _fake_gmail(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "ok": True,
            "email": "divyesh@mezudion.com",
            "attentionCount": 1,
            "items": [{"urgency": "high", "subject": "Interview invite", "sender": "hr@acme.com"}],
        }

    async def _fake_research(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "provider": "tavily",
            "query": "FastAPI lifespan",
            "data": {
                "results": [{"title": "FastAPI Lifespan", "url": "https://fastapi.tiangolo.com"}]
            },
        }

    monkeypatch.setattr(orchestrator, "call_llm", _fail_if_called)
    monkeypatch.setattr(orchestrator, "sync_and_triage_gmail", _fake_gmail)
    monkeypatch.setattr(orchestrator, "unified_research", _fake_research)

    db = _InMemOrchSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisTask: [JarvisTask(id="t1", title="Ship latency PR", status="pending")],
        }
    )
    redis = FakeRedis()

    status_res = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="What's on my plate?",
        save_messages=False,
    )
    assert status_res["model"] == "pre_router"
    assert "Ship latency PR" in status_res["reply"]

    gmail_res = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Do any emails in my Gmail need my attention?",
        save_messages=False,
    )
    assert gmail_res["model"] == "pre_router"
    assert "Interview invite" in gmail_res["reply"]

    research_res = await run_neural_turn(
        db,
        redis,  # type: ignore[arg-type]
        prompt="Search for FastAPI lifespan best practices",
        save_messages=False,
    )
    assert research_res["model"] == "pre_router"
    assert "FastAPI Lifespan" in research_res["reply"]

    assert llm_calls == []
    assert rag_calls == []
    # Streamed token frames published to Redis Pub/Sub
    token_frames = [
        json.loads(msg)
        for ch, msg in redis.published
        if ch == LIVE_EVENTS_CHANNEL and '"kind": "token"' in msg
    ]
    assert len(token_frames) >= 3


@pytest.mark.asyncio
async def test_ambiguous_prompt_calls_llm_and_enqueues_background_jobs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_no_rag(monkeypatch)
    enqueued = _patch_enqueue(monkeypatch)
    captured_calls: list[dict[str, Any]] = []

    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args
        captured_calls.append(kwargs)
        if len(captured_calls) == 1:
            return {
                "text": "",
                "model": "gemini-2.5-flash",
                "tool_calls": [
                    {
                        "id": "tc-1",
                        "name": "propose_crud",
                        "arguments": {
                            "entity": "project",
                            "operation": "create",
                            "summary": "Create project: Agency Leads",
                            "data": {"title": "Agency Leads"},
                        },
                    }
                ],
            }
        raise AssertionError("Synthesis hop should be skipped after propose_crud only")

    monkeypatch.setattr(orchestrator, "call_llm", _fake_call_llm)

    db = _InMemOrchSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            PersonaConfig: [
                PersonaConfig(version=1, systemPrompt="You are JARVIS.", changeSummary="init")
            ],
        }
    )
    redis = FakeRedis()
    res = await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="Create a project 'Agency Leads' with 2 tasks and ₹5000 budget",
        save_messages=True,
        session_id="sess-1",
    )

    # Ambiguous/compound prompt called call_llm once, then skipped synthesis hop
    assert len(captured_calls) == 1
    assert len(captured_calls[0]["tools"]) <= 8
    # Stable prefix: system_prompt does not include dynamic routing/session lines
    assert "Active routing mode:" not in captured_calls[0]["system_prompt"]
    assert "Active routing mode:" in captured_calls[0]["user_prompt"]

    assert len(res["proposals"]) == 1
    assert "Queued approval proposal" in res["reply"]
    assert res["skillSuggestion"] is None

    job_names = [name for name, _ in enqueued]
    assert "distill_turn_memory_job" in job_names
    assert "suggest_skill_from_turn_job" in job_names


@pytest.mark.asyncio
async def test_assistant_name_overrides_persona_config_in_system_prompt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)
    captured_calls: list[dict[str, Any]] = []

    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        captured_calls.append(kwargs)
        return {"text": "I am ready.", "model": "gemini-2.5-flash", "tool_calls": []}

    monkeypatch.setattr(orchestrator, "call_llm", _fake_call_llm)

    db = _InMemOrchSession(
        {
            JarvisSettings: [
                JarvisSettings(id="singleton", assistantName="FRIDAY"),
            ],
            PersonaConfig: [
                PersonaConfig(
                    version=1,
                    systemPrompt="You are {{ASSISTANT_NAME}}, Divyesh's AI.",
                    changeSummary="init",
                )
            ],
        }
    )
    redis = FakeRedis()
    await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="What is your name?",
        save_messages=False,
    )
    system_prompt = captured_calls[0]["system_prompt"]
    assert "Your name is FRIDAY" in system_prompt
    assert "You are FRIDAY, Divyesh's AI." in system_prompt
    assert "{{ASSISTANT_NAME}}" not in system_prompt


@pytest.mark.asyncio
async def test_parallel_read_tools_and_payload_projection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # This fixture asserts legacy v1 tool names (`life_os_read`, `gmail_check_attention`, `research`).
    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "off")
    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)
    captured_calls: list[dict[str, Any]] = []

    async def _fake_gmail(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {"ok": True, "email": "d@m.com", "attentionCount": 0, "items": []}

    async def _fake_research(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "provider": "firecrawl",
            "query": "AI news",
            "data": {
                "pages": [{"url": "https://example.com", "content": "X" * 3000}],
                "results": [{"title": "AI", "url": "https://example.com", "snippet": "Summary"}],
            },
        }

    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args
        captured_calls.append(kwargs)
        if len(captured_calls) == 1:
            return {
                "text": "",
                "model": "gemini-2.5-flash",
                "tool_calls": [
                    {"id": "1", "name": "life_os_read", "arguments": {}},
                    {"id": "2", "name": "gmail_check_attention", "arguments": {}},
                    {"id": "3", "name": "research", "arguments": {"query": "AI news"}},
                ],
            }
        return {"text": "Synthesized summary.", "model": "gemini-2.5-flash", "tool_calls": []}

    monkeypatch.setattr(orchestrator, "call_llm", _fake_call_llm)
    monkeypatch.setattr(orchestrator, "sync_and_triage_gmail", _fake_gmail)
    monkeypatch.setattr(orchestrator, "unified_research", _fake_research)

    db = _InMemOrchSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    redis = FakeRedis()
    res = await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="Summarize my tasks, check Gmail, and research AI news",
        save_messages=False,
    )

    assert len(captured_calls) == 2
    assert res["reply"] == "Synthesized summary."
    # Synthesis hop receives projected payload without raw 3000-char page body
    assert "X" * 500 not in captured_calls[1]["user_prompt"]

    projected = _project_tool_result(
        "scrape_website",
        {
            "url": "https://example.com",
            "pages": [{"url": "https://example.com", "content": "A" * 2000}],
        },
    )
    assert len(projected["summary"]) <= 240
    assert "pages" not in projected


@pytest.mark.asyncio
async def test_llm_router_filters_reasoning_and_write_unsafe_and_pins_tool_choice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    monkeypatch.setenv("GEMINI_API_KEY", "AIza_test")
    monkeypatch.setenv("OPENAI_API_KEY", "sk_test")
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi_test")

    db = _InMemOrchSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    redis = FakeRedis()
    candidates, _ = await select_candidate_models(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        require_tools=True,
        require_write_safe=True,
        prefer_fast_non_reasoning=True,
    )
    ids = {c.model_id for c in candidates}
    assert "gemini-3.8-flash" in ids
    assert "gemini-4-hydrogen" not in ids  # reasoning model excluded on tool hop
    assert "o4-mini" not in ids  # reasoning model excluded on tool hop
    assert "nvidia/nemotron-3.5-bolt-e4b" not in ids  # write_safe=False excluded
    assert "google/gemma-3-12b-it" not in ids  # supports_tools=False excluded

    # Verify call_llm forwards pinned tool_choice and low max_tokens on tool hops
    seen_payloads: list[dict[str, Any]] = []

    class _FakeResp:
        status_code = 200
        text = "{}"

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "functionCall": {
                                        "name": "propose_crud",
                                        "args": {"entity": "task"},
                                    }
                                }
                            ]
                        }
                    }
                ]
            }

    class _FakeHttp:
        async def post(self, url: str, **kwargs: Any) -> _FakeResp:
            seen_payloads.append({"url": url, "json": kwargs.get("json")})
            return _FakeResp()

    monkeypatch.setattr("app.services.llm_router.get_http_client", lambda: _FakeHttp())
    out = await call_llm(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        system_prompt="System",
        user_prompt="Update task",
        tools=select_tools_for_agents(["life_os"]),
        tool_choice="propose_crud",
        provider_override="gemini",
        model_override="gemini-3.8-flash",
    )
    assert out["tool_calls"][0]["name"] == "propose_crud"
    sent = seen_payloads[0]["json"]
    assert sent["generationConfig"]["maxOutputTokens"] == 400
    assert sent["toolConfig"]["functionCallingConfig"]["allowedFunctionNames"] == ["propose_crud"]


@pytest.mark.asyncio
async def test_life_os_and_research_redis_caches_and_invalidation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _InMemOrchSession(
        {
            JarvisTask: [JarvisTask(id="t1", title="Initial Task", status="pending")],
        }
    )
    redis = FakeRedis()

    snap1 = await read_life_os_snapshot(db, redis_client=redis)  # type: ignore[arg-type]
    assert len(snap1["tasks"]) == 1

    # Mutate in-memory DB without invalidating cache: should return cached snapshot
    db.rows[JarvisTask].append(JarvisTask(id="t2", title="Second Task", status="pending"))
    snap_cached = await read_life_os_snapshot(db, redis_client=redis)  # type: ignore[arg-type]
    assert len(snap_cached["tasks"]) == 1

    # Approving a proposal invalidates the snapshot cache
    payload = {"entity": "task", "operation": "create", "after": {"title": "Third Task"}}
    prop = JarvisProposal(
        id="p-1",
        source="neural_core",
        kind="life_os_crud",
        summary="Create task: Second Task",
        payload=payload,
        payloadHash=hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24],
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=1),
    )
    db.add(prop)
    await decide_proposal_with_side_effect(db, redis, proposal=prop, action="approve")  # type: ignore[arg-type]
    snap_fresh = await read_life_os_snapshot(db, redis_client=redis)  # type: ignore[arg-type]
    assert len(snap_fresh["tasks"]) == 3

    await invalidate_life_os_snapshot_cache(redis)  # type: ignore[arg-type]

    # Research Redis TTL cache (600s) keyed by normalized query
    research_calls = 0

    async def _fake_unified(*args: Any, **kwargs: Any) -> dict[str, Any]:
        nonlocal research_calls
        del args, kwargs
        research_calls += 1
        return {
            "provider": "tavily",
            "query": "ai agents",
            "data": {"results": [{"title": "AI Agents", "url": "https://example.com"}]},
        }

    monkeypatch.setattr(orchestrator, "unified_research", _fake_unified)
    handle = await start_run(db, redis, trigger_type="chat", title="cache test")  # type: ignore[arg-type]
    r1 = await _execute_tool_call(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        handle,
        name="research",
        args={"query": "  AI   Agents "},
        prompt="AI Agents",
    )
    r2 = await _execute_tool_call(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        handle,
        name="research",
        args={"query": "ai agents"},
        prompt="ai agents",
    )
    assert research_calls == 1
    assert r1 == r2


def test_format_model_ref_avoids_duplicate_vendor_prefix() -> None:
    assert (
        _format_model_ref("nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b")
        == "nvidia/nemotron-3.5-lightning-30b-a3b"
    )
    assert _format_model_ref("groq", "openai/gpt-oss-120b") == "groq/openai/gpt-oss-120b"
    assert _format_model_ref("gemini", "gemini-2.5-flash") == "gemini-2.5-flash"


@pytest.mark.asyncio
async def test_neural_turn_strips_foreign_history_contamination(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)
    captured_calls: list[dict[str, Any]] = []

    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args
        captured_calls.append(kwargs)
        return {
            "text": "Hello! How can I help you today?",
            "model": "groq/openai/gpt-oss-120b",
            "tool_calls": [],
        }

    monkeypatch.setattr(orchestrator, "call_llm", _fake_call_llm)

    db = _InMemOrchSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            PersonaConfig: [
                PersonaConfig(version=1, systemPrompt="You are JARVIS.", changeSummary="init")
            ],
            JarvisMessage: [
                JarvisMessage(
                    id="m-bad",
                    sessionId=None,
                    role="assistant",
                    content="Hola de nuevo. ¿En qué más puedo ayudarte hoy?",
                ),
                JarvisMessage(
                    id="m-good",
                    sessionId=None,
                    role="user",
                    content="What are my open tasks?",
                ),
            ],
        }
    )
    redis = FakeRedis()
    res = await run_neural_turn(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        prompt="Hello, Jarvis",
        save_messages=False,
    )
    assert res["reply"] == "Hello! How can I help you today?"
    assert len(captured_calls) == 1
    assert "Language rule:" in captured_calls[0]["system_prompt"]
    history_contents = [m["content"] for m in captured_calls[0]["history"]]
    assert "Hola de nuevo. ¿En qué más puedo ayudarte hoy?" not in history_contents
    assert "What are my open tasks?" in history_contents


@pytest.mark.asyncio
async def test_unthreaded_history_is_private_to_legacy_owner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core.utils import AccountScope

    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)
    calls = []

    async def capture(*args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs["history"])
        return {"text": "Hello!", "model": "test", "tool_calls": []}

    monkeypatch.setattr(orchestrator, "call_llm", capture)
    db = _InMemOrchSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            JarvisMessage: [
                JarvisMessage(
                    id="legacy", role="user", sessionId=None, content="My old private note."
                )
            ],
        }
    )
    await run_neural_turn(
        db,
        FakeRedis(),
        prompt="Hello",
        save_messages=False,
        scope=AccountScope(owner_id="another-owner"),
    )
    assert calls == [[]]


@pytest.mark.asyncio
async def test_listening_mode_does_not_dispatch_or_claim_a_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services import background_agents

    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)

    async def unexpected(*args: Any, **kwargs: Any) -> None:
        pytest.fail("A listening turn must not start background work")

    monkeypatch.setattr(background_agents, "dispatch_tasks", unexpected)
    db = _InMemOrchSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    result = await run_neural_turn(
        db,
        FakeRedis(),
        prompt="Research indexing in the background. Just acknowledge until I say done.",
    )
    assert result["model"] == "ack_mode"
    assert result["memoryReceipt"]["savedCount"] == 0
    assert "saved" not in result["reply"].lower()
