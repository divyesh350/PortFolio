"""
File: test_phase8a_live_registry.py
Description: Phase 8A tests verifying `build_live_registry` bindings, `PgReceiptStore`
             idempotency over `ActionOperation`, and broker-routed cross-chat task recall.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest

from app.services.agent_runtime.broker import BrokerContext, InMemoryReceiptStore, invoke_tool
from app.services.agent_runtime.catalog.live_handlers import build_live_registry
from app.services.agent_runtime.contracts import (
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    WritePolicy,
)
from app.services.agent_runtime.policy import PolicyContext
from app.services.agent_runtime.receipts_pg import PgReceiptStore, tool_operation_key


def _pctx() -> PolicyContext:
    return PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy())


@pytest.mark.asyncio
async def test_live_registry_binds_real_research_life_os_and_source_handlers() -> None:
    """8A: Live registry replaces unwired stubs with real service-backed handlers."""

    async def _fake_search(_db: Any, query: str, free_only: bool = True) -> dict[str, Any]:
        return {
            "provider": "tavily",
            "results": [
                {"title": "Docs", "url": "https://docs.example.org", "snippet": f"Match {query}"}
            ],
        }

    async def _fake_life_os(_db: Any, *, entity: str, **kwargs: Any) -> dict[str, Any]:
        return {"entity": entity, "count": 1, "items": [{"id": "tk-1", "title": "Revise"}]}

    reg = build_live_registry(search_fn=_fake_search, life_os_reader_fn=_fake_life_os)
    bctx = BrokerContext(policy_ctx=_pctx(), run_id="r1", conversation_id="c1")
    receipts = InMemoryReceiptStore()

    s_out = await invoke_tool(
        bctx,
        ToolInvocation(call_id="c-search", name="web_search", arguments={"query": "langgraph"}),
        reg,
        receipts,
    )
    assert s_out.status == "ok"
    assert s_out.evidence and s_out.provider == "tavily"

    t_out = await invoke_tool(
        bctx,
        ToolInvocation(
            call_id="c-tasks",
            name="life_os_tasks_read",
            arguments={"entity": "tasks", "status": "open"},
        ),
        reg,
        receipts,
    )
    assert t_out.status == "ok"
    assert t_out.data["items"][0]["id"] == "tk-1"
    assert reg.get("get_source_messages") is not None


@pytest.mark.asyncio
async def test_pg_receipt_store_replays_completed_and_flags_unknown() -> None:
    """8A: `PgReceiptStore` deduplicates completed receipts and pauses unknown outcomes."""
    stored: dict[str, Any] = {}

    class _FakeScalar:
        def __init__(self, row: Any) -> None:
            self._row = row

        def scalar_one_or_none(self) -> Any:
            return self._row

    class _FakeDb:
        async def execute(self, stmt: Any) -> _FakeScalar:
            for key, row in stored.items():
                if key in str(stmt.compile().params.values()):
                    return _FakeScalar(row)
            return _FakeScalar(None)

        def add(self, obj: Any) -> None:
            stored[obj.operationKey] = obj

        async def flush(self) -> None:
            return None

    store = PgReceiptStore(_FakeDb())  # type: ignore[arg-type]
    res = ToolResult(call_id="call-1", tool="web_search", status="ok", data={"hits": 2})
    await store.store_completed("t1:u1", "run-1", "call-1", res)
    replayed = await store.find_completed("t1:u1", "run-1", "call-1")
    assert replayed is not None and replayed.data == {"hits": 2}

    unk_key = tool_operation_key("t1:u1", "run-1", "call-unk")
    stored[unk_key] = SimpleNamespace(
        operationKey=unk_key, status="unknown", kind="mcp_write", providerReceiptJson=None
    )
    unk = await store.find_completed("t1:u1", "run-1", "call-unk")
    assert unk is not None and unk.error_code == ToolErrorCode.AMBIGUOUS_OUTCOME


@pytest.mark.asyncio
async def test_search_tasks_tool_enforces_scope_and_updates_session_pointer() -> None:
    """8A: Cross-chat task recall tool returns unique match & saves session pointer."""
    now = datetime.now(UTC)
    row = SimpleNamespace(
        id="crm-1",
        tenantId="t1",
        ownerId="u1",
        title="Compare five CRM providers",
        status="paused",
        phase="waiting_retry",
        conversationId="old-chat",
        goalVersion=1,
        planRevision=1,
        checkpointVersion=2,
        graphVersion="v2",
        aliasesJson=[],
        tagsJson=["crm"],
        objectiveJson={"objective": "Compare CRM"},
        lastCheckpointJson={"completedStepIds": ["p1"], "remainingStepIds": ["p2"]},
        resultRef=None,
        errorCode="RATE_LIMIT",
        errorSummary="429",
        errorMessage=None,
        nextRetryAt=None,
        heartbeatAt=now,
        createdAt=now,
        updatedAt=now,
    )
    pointed: list[str] = []

    class _FakeDb:
        async def execute(self, _stmt: Any) -> Any:
            return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [row]))

    async def _remember(tid: str) -> None:
        pointed.append(tid)

    reg = build_live_registry(session_pointer_cb=_remember)
    bctx = BrokerContext(policy_ctx=_pctx(), run_id="r1", conversation_id="new-chat", db=_FakeDb())
    out = await invoke_tool(
        bctx,
        ToolInvocation(call_id="t1", name="search_tasks", arguments={"query": "CRM"}),
        reg,
        InMemoryReceiptStore(),
    )
    assert out.status == "ok"
    assert out.data["outcome"] == "unique"
    assert pointed == ["crm-1"]
