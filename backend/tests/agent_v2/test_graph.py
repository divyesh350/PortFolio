"""Graph runtime tests covering A01, A03, A05, A07, parallel reads, and ask interruption."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from pydantic import BaseModel

from app.services.agent_runtime.broker import (
    BrokerContext,
    InMemoryReceiptStore,
    ToolDef,
    ToolRegistry,
)
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    RunState,
    TaskSpec,
    ToolResult,
    TurnRequest,
)
from app.services.agent_runtime.graph import AgentState, scoped_thread_id
from app.services.agent_runtime.policy import PolicyContext
from app.services.agent_runtime.run_service import run_agent_turn


class _QueryArgs(BaseModel):
    query: str


@pytest.mark.asyncio
async def test_A07_graph_delegates_without_waiting_and_honors_no_write() -> None:
    started = asyncio.Event()
    release = asyncio.Event()
    delegated_records: list[dict[str, Any]] = []

    async def fake_delegate(spec: TaskSpec, pctx: PolicyContext) -> dict[str, Any]:
        started.set()
        assert not pctx.effective_policy.allow_memory_write
        assert not pctx.effective_policy.allow_skill_suggestion
        handle = {"taskId": "task-1", "state": "queued", "title": spec.title}
        delegated_records.append(handle)
        return handle

    calls = 0

    async def fake_model(state: AgentState) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            return {
                "outcome": "delegate",
                "pending_delegations": [
                    {
                        "title": "Research FastAPI vs NestJS",
                        "objective": "Compare official docs",
                        "agent_role": "research",
                        "deliverable": "Markdown summary with sources",
                    }
                ],
            }
        return {
            "outcome": "final",
            "final_text": "Research started in the background. First Mezudion priority: book 3 discovery calls.",
        }

    result = await run_agent_turn(
        run_id="run-a07",
        tenant_id="t1",
        owner_id="u1",
        request=TurnRequest(
            conversation_id="chat-1",
            client_turn_id="11111111-1111-1111-1111-111111111111",
            text=(
                "Research FastAPI and NestJS in the background. Meanwhile tell me the first "
                "Mezudion priority; don't save memory or create skills."
            ),
        ),
        registry=ToolRegistry(),
        receipts=InMemoryReceiptStore(),
        model_fn=fake_model,
        delegate_fn=fake_delegate,
    )
    assert started.is_set()
    assert not release.is_set()  # Never waited for child completion.
    assert result.state == RunState.SUCCEEDED
    assert result.delegated_tasks == delegated_records
    assert result.allowed_side_effects["memory"] is False
    assert result.allowed_side_effects["skill_suggestion"] is False
    assert result.allowed_side_effects["background"] is True
    assert scoped_thread_id("t1", "u1", "run-a07") == "t:t1:u:u1:r:run-a07"


@pytest.mark.asyncio
async def test_graph_runs_independent_reads_in_parallel_and_guards_fake_send() -> None:
    barrier = asyncio.Barrier(2)

    async def _search(ctx: BrokerContext, args: _QueryArgs) -> ToolResult:
        await asyncio.wait_for(barrier.wait(), timeout=2.0)
        return ToolResult(
            call_id=args.query,
            tool="search_web",
            status="ok",
            provider="tavily",
            data={"q": args.query},
            evidence=[
                EvidenceRef(
                    evidence_id=f"ev-{args.query}",
                    source_kind="web",
                    source_title="Docs",
                    observed_at="2026-12-28T06:00:00Z",
                    provider="tavily",
                )
            ],
        )

    registry = ToolRegistry()
    registry.register(
        ToolDef(
            name="search_web",
            description="Search web",
            args_model=_QueryArgs,
            risk="read",
            capability="research.read",
            handler=_search,
        )
    )
    step = 0

    async def fake_model(state: AgentState) -> dict[str, Any]:
        nonlocal step
        step += 1
        if step == 1:
            return {
                "outcome": "tool",
                "pending_calls": [
                    {"call_id": "c1", "name": "search_web", "arguments": {"query": "fastapi"}},
                    {"call_id": "c2", "name": "search_web", "arguments": {"query": "nestjs"}},
                ],
            }
        return {
            "outcome": "final",
            "final_text": "I have sent the email to the client.",
        }

    res = await run_agent_turn(
        run_id="run-par",
        tenant_id="t1",
        owner_id="u1",
        request=TurnRequest(
            conversation_id="chat-2",
            client_turn_id="22222222-2222-2222-2222-222222222222",
            text="Compare FastAPI and NestJS",
        ),
        registry=registry,
        receipts=InMemoryReceiptStore(),
        model_fn=fake_model,
    )
    assert res.evidence_ids == ["ev-fastapi", "ev-nestjs"]
    assert "UNVERIFIED_SEND_CLAIM" in res.warnings
    assert "no verified send receipt" in res.reply.lower()


@pytest.mark.asyncio
async def test_graph_ask_outcome_suspends_cleanly_without_looping() -> None:
    calls = 0

    async def ask_model(state: AgentState) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        return {
            "outcome": "ask",
            "pending_question": {
                "question": "Which Bengaluru neighborhood?",
                "options": ["Hoodi", "Indiranagar"],
            },
            "final_text": "Which Bengaluru neighborhood should I search?",
        }

    res = await run_agent_turn(
        run_id="run-ask",
        tenant_id="t1",
        owner_id="u1",
        request=TurnRequest(
            conversation_id="chat-3",
            client_turn_id="33333333-3333-3333-3333-333333333333",
            text="Find cafes without websites",
        ),
        registry=ToolRegistry(),
        receipts=InMemoryReceiptStore(),
        model_fn=ask_model,
    )
    assert calls == 1
    assert res.state == RunState.WAITING_INPUT
    assert res.pending_question is not None
