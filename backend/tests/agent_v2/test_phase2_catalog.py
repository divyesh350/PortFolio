"""
File: test_phase2_catalog.py
Description: Phase 2 tests for AF-16 (canonical catalog & pre-authorized discovery) and
             AF-17 (capability-first provider selection & semantic provenance).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import pytest
from pydantic import BaseModel

from app.services.agent_runtime.broker import (
    BrokerContext,
    InMemoryReceiptStore,
    ToolDef,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.catalog import (
    ProviderCandidate,
    ProviderCircuitBreaker,
    build_canonical_registry,
    discover_tools,
    select_providers,
)
from app.services.agent_runtime.contracts import (
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    WritePolicy,
)
from app.services.agent_runtime.domains.research import normalize_local_business_item
from app.services.agent_runtime.policy import PolicyContext, resolve_effective_policy


class _DummyArgs(BaseModel):
    q: str


def _policy_ctx(text: str = "") -> PolicyContext:
    return PolicyContext(
        tenant_id="t1",
        owner_id="u1",
        effective_policy=resolve_effective_policy(server_default=WritePolicy(), user_text=text),
    )


def test_discovery_filters_unauthorized_and_disconnected_before_ranking() -> None:
    """AF-16: Denied/disconnected/paid tools never appear in summaries or hydrated schemas."""
    reg = build_canonical_registry()
    # Explicit "no apply" / "don't email" removes external_write proposals before ranking.
    res = discover_tools(
        reg,
        query="draft email reply and send gmail invoice",
        policy_ctx=_policy_ctx("don't send email"),
        connected_connectors=frozenset(),
    )
    assert "comms_email_propose_send" not in res.matched_names
    assert len(res.summaries) <= 12
    assert len(res.hydrated_schemas) <= 4

    # free_only blocks metered/paid tools cleanly when cost policy marks them paid.
    reg2 = ToolRegistry()

    async def _ok(_ctx: object, _args: BaseModel) -> ToolResult:
        return ToolResult(call_id="1", tool="paid_search", status="ok")

    reg2.register(
        ToolDef(
            name="paid_search",
            description="Expensive search tool",
            args_model=_DummyArgs,
            risk="read",
            capability="web.search",
            handler=_ok,
            cost_tier="paid",
        )
    )
    res_free = discover_tools(reg2, query="search", policy_ctx=_policy_ctx(), free_only=True)
    assert res_free.matched_names == []
    assert res_free.filtered_out_count == 1


def test_discovery_handles_multilingual_and_typo_queries() -> None:
    """AF-16: Gujarati/Hinglish/typo prompts discover the right capability without routing tables."""
    reg = build_canonical_registry()
    ctx = _policy_ctx()

    r_gu = discover_tools(reg, query="aaje kya pending che mara mate?", policy_ctx=ctx)
    assert "life_os_tasks_read" in r_gu.matched_names[:4]

    r_typo = discover_tools(reg, query="find cafe in banglore who no website", policy_ctx=ctx)
    assert "discover_local_businesses" in r_typo.matched_names[:4]
    assert "verify_business_lead" in r_typo.matched_names[:4]

    r_task = discover_tools(reg, query="what happened to the CRM research?", policy_ctx=ctx)
    assert "search_tasks" in r_task.matched_names[:4]

    # Empty greeting triggers zero tools.
    r_empty = discover_tools(reg, query="", policy_ctx=ctx)
    assert r_empty.matched_names == []


@pytest.mark.asyncio
async def test_broker_rejects_stale_schema_digest_and_generation() -> None:
    """AF-23: Schema drift or revoked generation between selection and dispatch fails closed."""
    reg = ToolRegistry()

    async def _ok(_ctx: object, _args: BaseModel) -> ToolResult:
        return ToolResult(call_id="c1", tool="lookup", status="ok")

    reg.register(
        ToolDef(
            name="lookup",
            description="Lookup item",
            args_model=_DummyArgs,
            risk="read",
            capability="code.issues.read",
            handler=_ok,
            generation=2,
        )
    )
    bctx = BrokerContext(
        policy_ctx=_policy_ctx(),
        run_id="r1",
        conversation_id="c1",
        expected_schema_digest="stale-digest",
    )
    out = await invoke_tool(
        bctx,
        ToolInvocation(call_id="c1", name="lookup", arguments={"q": "x"}),
        reg,
        InMemoryReceiptStore(),
    )
    assert out.status == "error"
    assert out.error_code == ToolErrorCode.INVALID_ARGUMENT

    bctx_gen = BrokerContext(
        policy_ctx=_policy_ctx(),
        run_id="r1",
        conversation_id="c1",
        catalog_generation=1,
    )
    out_gen = await invoke_tool(
        bctx_gen,
        ToolInvocation(call_id="c2", name="lookup", arguments={"q": "x"}),
        reg,
        InMemoryReceiptStore(),
    )
    assert out_gen.status == "blocked"
    assert out_gen.error_code == ToolErrorCode.POLICY_DENIED


def test_provider_selector_picks_single_best_and_honors_breaker() -> None:
    """AF-17: Selects best eligible provider, honors explicit preference, and opens breaker."""
    cands = [
        ProviderCandidate(
            provider_id="google_places",
            capability="local_business.search",
            supported_fields=frozenset({"name", "address", "rating", "website"}),
            cost_tier="metered",
            reliability_score=0.95,
        ),
        ProviderCandidate(
            provider_id="web_fallback",
            capability="local_business.search",
            supported_fields=frozenset({"name", "url", "snippet"}),
            cost_tier="free",
            reliability_score=0.70,
            preserves_exact_schema=False,
        ),
        ProviderCandidate(
            provider_id="paid_dir",
            capability="local_business.search",
            supported_fields=frozenset({"name", "address"}),
            cost_tier="paid",
        ),
    ]
    sel = select_providers(
        cands,
        capability="local_business.search",
        required_fields=frozenset({"name", "address", "website"}),
        free_only=True,
    )
    assert sel.primary is not None and sel.primary.provider_id == "google_places"
    assert sel.rejected["paid_dir"] == "paid_blocked"

    breaker = ProviderCircuitBreaker(failure_threshold=2, cooldown_seconds=60)
    breaker.record_failure("google_places", now=10.0)
    breaker.record_failure("google_places", now=11.0)
    sel_after = select_providers(
        cands,
        capability="local_business.search",
        breaker=breaker,
        free_only=True,
        preferred_provider="google_places",
        now=12.0,
    )
    assert sel_after.primary is not None and sel_after.primary.provider_id == "web_fallback"
    assert sel_after.explicit_unavailable is True
    assert sel_after.rejected["google_places"] == "circuit_open"


def test_missing_website_stays_not_listed_never_no_site_found() -> None:
    """AF-17: Missing website field in Places payload must never imply absence."""
    item = normalize_local_business_item(
        {"name": "Aura Spa", "rating": 4.6}, provider="google_places"
    )
    assert item["website"] is None
    assert item["website_status"] == "not_listed"

    web_item = normalize_local_business_item(
        {"name": "Aura Spa", "rating": 4.6}, provider="web_fallback"
    )
    assert web_item["rating"] is None
    assert web_item["website_status"] == "not_listed"
