"""
File: test_phase6_mcp_and_scale.py
Description: Phase 6 tests for AF-21-24 (SSRF guards, cursor loops, schema validation,
             dual-server alias collision freedom, live revocation, and 10k-tool scale bench).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import time
from typing import Any

import pytest
from pydantic import BaseModel

from app.services.agent_runtime.broker import (
    BrokerContext,
    InMemoryReceiptStore,
    ToolDef,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.catalog.discovery import discover_tools
from app.services.agent_runtime.catalog.mcp_lifecycle import register_normalized_mcp_tools
from app.services.agent_runtime.catalog.mcp_transport import (
    McpValidationError,
    fetch_all_mcp_tools,
    normalize_mcp_tools,
    validate_mcp_endpoint_url,
)
from app.services.agent_runtime.contracts import (
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    WritePolicy,
)
from app.services.agent_runtime.policy import PolicyContext


def _ctx() -> PolicyContext:
    return PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy())


def test_ssrf_and_https_guards_reject_unsafe_mcp_endpoints() -> None:
    """AF-22: Reject HTTP, creds, private IPs, and cloud metadata hosts."""
    for bad in (
        "http://example.com/mcp",
        "https://user:pass@example.com/mcp",
        "https://127.0.0.1/mcp",
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.5/mcp",
        "https://metadata.google.internal/mcp",
    ):
        with pytest.raises(McpValidationError):
            validate_mcp_endpoint_url(bad, allow_localhost=False)

    assert (
        validate_mcp_endpoint_url("https://mcp.vendor.example/v1")
        == "https://mcp.vendor.example/v1"
    )
    assert (
        validate_mcp_endpoint_url("http://localhost:9001/mcp", allow_localhost=True)
        == "http://localhost:9001/mcp"
    )


@pytest.mark.asyncio
async def test_pagination_exhaustion_and_repeated_cursor_detection() -> None:
    """AF-22: Cursor pagination collects all pages and rejects infinite cursor loops."""
    pages = {
        None: {"tools": [{"name": "a"}], "nextCursor": "c2"},
        "c2": {"tools": [{"name": "b"}]},
    }

    async def _list(cur: str | None) -> dict[str, Any]:
        return pages[cur]

    collected = await fetch_all_mcp_tools(_list)
    assert [t["name"] for t in collected] == ["a", "b"]

    async def _loop(cur: str | None) -> dict[str, Any]:
        return {"tools": [{"name": "x"}], "nextCursor": "same"}

    with pytest.raises(McpValidationError, match="repeated"):
        await fetch_all_mcp_tools(_loop)


def test_normalize_rejects_refs_deep_nesting_and_leaves_unclassified_blocked() -> None:
    """AF-22: Unresolved $ref, deep schemas, and duplicate names fail; unknown ops stay unclassified."""
    with pytest.raises(McpValidationError, match=r"\$ref"):
        normalize_mcp_tools(
            connection_id="c1",
            connection_slug="jira",
            generation=1,
            raw_tools=[{"name": "search", "inputSchema": {"$ref": "https://evil/schema"}}],
        )

    nested: dict[str, Any] = {"type": "string"}
    for _ in range(10):
        nested = {"type": "object", "properties": {"x": nested}}
    with pytest.raises(McpValidationError, match="depth"):
        normalize_mcp_tools(
            connection_id="c1",
            connection_slug="jira",
            generation=1,
            raw_tools=[{"name": "deep", "inputSchema": nested}],
        )

    items = normalize_mcp_tools(
        connection_id="c1",
        connection_slug="jira",
        generation=1,
        raw_tools=[{"name": "mystery_op", "description": "Unclassified"}],
    )
    assert items[0].risk == "unclassified"


@pytest.mark.asyncio
async def test_two_servers_same_search_name_and_live_revocation() -> None:
    """AF-24: Dual `search` tools remain distinct; revoking blocks page 2 with zero fallback."""
    t_a = normalize_mcp_tools(
        connection_id="conn-a",
        connection_slug="github",
        generation=1,
        raw_tools=[
            {
                "name": "search",
                "description": "Search GitHub issues",
                "inputSchema": {"type": "object", "required": ["query"]},
            }
        ],
        trusted_risk_map={"search": "read"},
    )
    t_b = normalize_mcp_tools(
        connection_id="conn-b",
        connection_slug="tracker2",
        generation=1,
        raw_tools=[
            {
                "name": "search",
                "description": "Search checkout issues",
                "inputSchema": {"type": "object", "required": ["query"]},
            }
        ],
        trusted_risk_map={"search": "read"},
    )
    assert t_a[0].model_alias != t_b[0].model_alias

    active = {("conn-a", 1): True, ("conn-b", 1): True}
    reg = ToolRegistry()

    async def _call(cid: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
        return {"connection": cid, "tool": name, "args": args}

    aliases = register_normalized_mcp_tools(
        reg,
        [*t_a, *t_b],
        is_connection_active=lambda cid, gen: active.get((cid, gen), False),
        call_fn=_call,
    )
    assert len(aliases) == 2

    bctx = BrokerContext(policy_ctx=_ctx(), run_id="r1", conversation_id="c1")
    ok_res = await invoke_tool(
        bctx,
        ToolInvocation(call_id="p1", name=t_b[0].model_alias, arguments={"query": "checkout"}),
        reg,
        InMemoryReceiptStore(),
    )
    assert ok_res.status == "ok"
    assert ok_res.data["remote"]["connection"] == "conn-b"

    # Remove server B before page 2 -> blocked, zero fallback to server A.
    active[("conn-b", 1)] = False
    blocked_res = await invoke_tool(
        bctx,
        ToolInvocation(call_id="p2", name=t_b[0].model_alias, arguments={"query": "checkout"}),
        reg,
        InMemoryReceiptStore(),
    )
    assert blocked_res.status == "blocked"
    assert blocked_res.error_code == ToolErrorCode.POLICY_DENIED


def test_scale_benchmark_10_to_10000_tools_stays_bounded() -> None:
    """AF-23/24: Catalog discovery respects <=12 summaries / <=4 schemas even at 10k tools."""

    class _Args(BaseModel):
        q: str

    async def _noop(_ctx: Any, _args: BaseModel) -> ToolResult:
        return ToolResult(call_id="1", tool="t", status="ok")

    for size in (10, 100, 1_000, 10_000):
        reg = ToolRegistry()
        for i in range(size):
            reg.register(
                ToolDef(
                    name=f"plugin_tool_{i}",
                    description=f"Generic noise tool number {i} for catalog benchmarking.",
                    args_model=_Args,
                    risk="read",
                    capability=f"noise.op_{i}",
                    handler=_noop,
                )
            )
        reg.register(
            ToolDef(
                name="tracker_checkout_issues",
                description="Summarize unresolved checkout issues from the issue tracker.",
                args_model=_Args,
                risk="read",
                capability="code.issues.read",
                handler=_noop,
                tags=("checkout", "issues", "tracker", "unresolved"),
            )
        )
        t0 = time.monotonic()
        res = discover_tools(
            reg,
            query="unresolved checkout issues from tracker",
            policy_ctx=_ctx(),
        )
        elapsed_ms = (time.monotonic() - t0) * 1000.0
        assert len(res.summaries) <= 12
        assert len(res.hydrated_schemas) <= 4
        assert "tracker_checkout_issues" in res.matched_names[:4]
        assert elapsed_ms < 2_000.0
