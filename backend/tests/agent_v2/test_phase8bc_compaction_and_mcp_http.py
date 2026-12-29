"""
File: test_phase8bc_compaction_and_mcp_http.py
Description: Tests for Phase 8B (async compaction dedupe, sync fallback) and
             Phase 8C (DNS SSRF blocking, live registry slots fix).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import socket
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.services.agent_runtime.broker import InMemoryReceiptStore, ToolRegistry
from app.services.agent_runtime.catalog.mcp_transport import (
    McpValidationError,
    verify_dns_not_private,
)
from app.services.agent_runtime.compactor import (
    bounded_sync_fallback_messages,
    enqueue_compaction_if_needed,
)
from app.services.agent_runtime.orchestrator_v2 import run_lead_turn_v2
from tests.fakes import FakeRedis


@pytest.mark.asyncio
async def test_async_compaction_deduplicates_duplicate_jobs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """8B: Duplicate compaction triggers enqueue only one background ARQ job."""
    enqueued: list[tuple[Any, ...]] = []

    async def _fake_enqueue(*args: Any, **kwargs: Any) -> bool:
        enqueued.append(args)
        return True

    import app.core.utils as utils_mod

    monkeypatch.setattr(utils_mod, "enqueue_arq_job", _fake_enqueue)
    redis = FakeRedis()
    msgs = [{"id": f"m-{i}", "role": "user", "content": "long text " * 60} for i in range(20)]
    scope = AccountScope(tenant_id="t1", owner_id="u1")

    first = await enqueue_compaction_if_needed(
        redis, scope=scope, session_id="s1", messages=msgs, input_budget_tokens=600
    )
    second = await enqueue_compaction_if_needed(
        redis, scope=scope, session_id="s1", messages=msgs, input_budget_tokens=600
    )
    assert first is True
    assert second is False
    assert len(enqueued) == 1


def test_bounded_sync_fallback_keeps_recent_and_preserves_older_negations() -> None:
    """8B: Sync reduction fallback never silently drops user prohibitions from older turns."""
    msgs = [
        {"id": "m0", "role": "user", "content": "Find backend roles. Do not apply to anything."},
        *[{"id": f"m{i}", "role": "assistant", "content": "x" * 200} for i in range(1, 12)],
    ]
    kept, negs = bounded_sync_fallback_messages(msgs, input_budget_tokens=500, keep_recent=4)
    assert len(kept) <= 4
    assert any("Do not apply" in n for n in negs)


@pytest.mark.asyncio
async def test_run_lead_turn_v2_direct_executes_react_subgraph() -> None:
    """8B: `run_lead_turn_v2` routes a simple greeting through ReAct subgraph with 0 tools."""

    async def _decide(_state: dict[str, Any]) -> dict[str, Any]:
        return {"outcome": "final", "final_text": "Hello! Ready to help."}

    prepared, res = await run_lead_turn_v2(
        run_id="r-lead",
        conversation_id="c1",
        tenant_id="t1",
        owner_id="u1",
        raw_text="good morning",
        registry=ToolRegistry(),
        receipts=InMemoryReceiptStore(),
        decide_fn=_decide,
    )
    assert prepared.selected_strategy == "direct"
    assert res.status == "complete"
    assert res.tool_calls_used == 0


@pytest.mark.asyncio
async def test_dns_ssrf_guard_blocks_private_resolution(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """8C: Hostname resolving to RFC1918 / metadata IP is rejected before connecting."""

    def _fake_getaddrinfo(host: str, port: Any, type: int = 0) -> list[Any]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 0))]

    monkeypatch.setattr(socket, "getaddrinfo", _fake_getaddrinfo)
    with pytest.raises(McpValidationError, match="prohibited IP"):
        await verify_dns_not_private("https://rebind.attacker.example/mcp", allow_localhost=False)
