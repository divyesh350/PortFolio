"""Unit tests for JARVIS 2.0 policy, tool broker, contracts, and evidence validator."""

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
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    LeadCandidate,
    ObservedField,
    RunState,
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    WritePolicy,
    is_valid_transition,
)
from app.services.agent_runtime.evidence import (
    validate_leads,
    validate_response_claims,
)
from app.services.agent_runtime.policy import (
    HARD_DENIED_CAPABILITIES,
    PolicyContext,
    evaluate_tool_permission,
    extract_turn_prohibitions,
    resolve_effective_policy,
    side_effect_allowed,
)


class _DummyArgs(BaseModel):
    query: str


def test_run_state_transitions_enforced() -> None:
    assert is_valid_transition(RunState.QUEUED, RunState.RUNNING)
    assert is_valid_transition(RunState.RUNNING, RunState.WAITING_APPROVAL)
    assert is_valid_transition(RunState.WAITING_APPROVAL, RunState.RUNNING)
    assert not is_valid_transition(RunState.SUCCEEDED, RunState.RUNNING)
    assert not is_valid_transition(RunState.CANCELLED, RunState.QUEUED)


def test_A03_prohibitions_block_memory_skills_and_writes() -> None:
    prompt = (
        "Research FastAPI and NestJS in the background. Meanwhile tell me the first "
        "Mezudion priority; don't save memory, don't create skills, and don't modify other data."
    )
    policy = resolve_effective_policy(
        server_default=WritePolicy(allow_memory_write=True, allow_skill_suggestion=True),
        user_text=prompt,
    )
    assert not side_effect_allowed(policy, "memory")
    assert not side_effect_allowed(policy, "skill_suggestion")
    assert not side_effect_allowed(policy, "artifact")
    assert side_effect_allowed(policy, "background")
    # Client cannot widen capabilities past server or turn denials.
    widened = resolve_effective_policy(
        server_default=WritePolicy(allow_external_write=False),
        user_text=prompt,
        client_preferences=WritePolicy(
            allow_memory_write=True,
            allow_skill_suggestion=True,
            allow_external_write=True,
        ),
    )
    assert not widened.allow_memory_write
    assert not widened.allow_skill_suggestion
    assert not widened.allow_external_write
    for hard in HARD_DENIED_CAPABILITIES:
        assert hard in widened.denied_capabilities


def test_A30_temporary_chat_blocks_all_durable_writes() -> None:
    policy = resolve_effective_policy(
        server_default=WritePolicy(),
        user_text="Remember my favorite stack is FastAPI",
        temporary=True,
    )
    assert not policy.allow_memory_write
    assert not policy.allow_skill_suggestion
    assert not policy.allow_artifact_write
    assert not policy.allow_background_task
    ctx = PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=policy, temporary=True)
    assert evaluate_tool_permission(ctx, capability="memory.write", risk="local_write") == "deny"
    assert evaluate_tool_permission(ctx, capability="gmail.send", risk="external_write") == "deny"
    assert evaluate_tool_permission(ctx, capability="calendar.read", risk="read") == "allow"


def test_extract_turn_prohibitions_catches_send_and_delete() -> None:
    policy = extract_turn_prohibitions("Draft only, don't send or delete anything.")
    assert "gmail.send" in policy.denied_capabilities
    assert "external_write" in policy.denied_capabilities
    assert "data.delete" in policy.denied_capabilities


@pytest.mark.asyncio
async def test_broker_blocks_denied_capabilities_and_deduplicates_reads() -> None:
    calls: list[str] = []

    async def _read_handler(ctx: BrokerContext, args: _DummyArgs) -> ToolResult:
        calls.append(args.query)
        return ToolResult(call_id="c1", tool="search_web", status="ok", data={"q": args.query})

    async def _send_handler(ctx: BrokerContext, args: _DummyArgs) -> ToolResult:
        raise AssertionError("Denied handler must never execute")

    registry = ToolRegistry()
    registry.register(
        ToolDef(
            name="search_web",
            description="Search public web sources",
            args_model=_DummyArgs,
            risk="read",
            capability="research.read",
            handler=_read_handler,
            tags=("web", "search"),
        )
    )
    registry.register(
        ToolDef(
            name="gmail_send",
            description="Send email",
            args_model=_DummyArgs,
            risk="external_write",
            capability="gmail.send",
            handler=_send_handler,
        )
    )
    assert [t["name"] for t in registry.search("web search")] == ["search_web"]

    receipts = InMemoryReceiptStore()
    ctx = BrokerContext(
        policy_ctx=PolicyContext(
            tenant_id="t1",
            owner_id="u1",
            effective_policy=resolve_effective_policy(
                server_default=WritePolicy(), user_text="don't send email"
            ),
        ),
        run_id="run-1",
        conversation_id="chat-1",
    )

    first = await invoke_tool(
        ctx,
        ToolInvocation(call_id="c1", name="search_web", arguments={"query": "hoodi"}),
        registry,
        receipts,
    )
    second = await invoke_tool(
        ctx,
        ToolInvocation(call_id="c1", name="search_web", arguments={"query": "hoodi"}),
        registry,
        receipts,
    )
    assert first.status == "ok" and second.status == "ok"
    assert calls == ["hoodi"]

    blocked = await invoke_tool(
        ctx,
        ToolInvocation(call_id="c2", name="gmail_send", arguments={"query": "hi"}),
        registry,
        receipts,
    )
    assert blocked.status == "blocked"
    assert blocked.error_code == ToolErrorCode.POLICY_DENIED

    unknown = await invoke_tool(
        ctx, ToolInvocation(call_id="c3", name="nonexistent", arguments={}), registry, receipts
    )
    assert unknown.error_code == ToolErrorCode.UNKNOWN_TOOL

    bad_args = await invoke_tool(
        ctx,
        ToolInvocation(call_id="c4", name="search_web", arguments={"wrong": 1}),
        registry,
        receipts,
    )
    assert bad_args.error_code == ToolErrorCode.INVALID_ARGUMENT


@pytest.mark.asyncio
async def test_broker_routes_unapproved_external_write_to_proposal() -> None:
    async def _send_handler(ctx: BrokerContext, args: _DummyArgs) -> ToolResult:
        raise AssertionError("Must not run before approval")

    registry = ToolRegistry()
    registry.register(
        ToolDef(
            name="gmail_send",
            description="Send email",
            args_model=_DummyArgs,
            risk="external_write",
            capability="gmail.send",
            handler=_send_handler,
        )
    )
    receipts = InMemoryReceiptStore()
    ctx = BrokerContext(
        policy_ctx=PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy()),
        run_id="run-2",
        conversation_id="chat-2",
    )
    result = await invoke_tool(
        ctx,
        ToolInvocation(call_id="c-prop", name="gmail_send", arguments={"query": "draft"}),
        registry,
        receipts,
    )
    assert result.status == "needs_approval"
    assert result.proposal_id == "prop-c-prop"
    assert len(receipts.proposals) == 1


def test_A04_A05_validate_leads_and_response_claims() -> None:
    ev_places = EvidenceRef(
        evidence_id="ev-1",
        source_kind="connector",
        source_title="Google Places",
        observed_at="2026-12-28T05:30:00Z",
        provider="google_places",
    )
    ev_web = EvidenceRef(
        evidence_id="ev-2",
        source_kind="web",
        source_title="Directory check",
        source_url="https://dir.example.in/cafe",
        observed_at="2026-12-28T05:31:00Z",
        provider="tavily",
    )
    ev_map = {"ev-1": ev_places, "ev-2": ev_web}

    candidates = [
        LeadCandidate(
            candidate_id="lead-bad-cat",
            name=ObservedField(value="City Super Bazaar", evidence_ids=["ev-1"], status="verified"),
            category=ObservedField(value="supermarket", evidence_ids=["ev-1"], status="verified"),
            address=ObservedField(value="Hoodi", evidence_ids=["ev-1"], status="verified"),
            location_match=True,
            category_match=False,
        ),
        LeadCandidate(
            candidate_id="lead-good",
            name=ObservedField(value="Bean House Hoodi", evidence_ids=["ev-1"], status="verified"),
            category=ObservedField(value="cafe", evidence_ids=["ev-1"], status="verified"),
            address=ObservedField(
                value="Hoodi, Bengaluru", evidence_ids=["ev-1"], status="verified"
            ),
            email=ObservedField(
                value="hello@example.com", evidence_ids=["ev-1"], status="verified"
            ),
            phone=ObservedField(
                value="+91 99999 00000", evidence_ids=["fake-ref"], status="verified"
            ),
            website_status="no_site_found",
            website_checks=["ev-1"],  # only 1 check -> must downgrade to unverified
            location_match=True,
            category_match=True,
        ),
    ]
    valid = validate_leads(candidates, ev_map)
    assert [c.candidate_id for c in valid] == ["lead-good"]
    lead = valid[0]
    assert lead.email.value is None and lead.email.status == "missing"
    assert lead.phone.value is None and lead.phone.status == "missing"
    assert lead.website_status == "unverified"

    honest_reply = "Google Places is not configured yet, so I couldn't retrieve café ratings."
    checked, warnings = validate_response_claims(
        honest_reply, evidence_by_id={}, executed_providers=set()
    )
    assert checked == honest_reply
    assert warnings == []

    bad_claim, warnings2 = validate_response_claims(
        "I retrieved from Google Places 10 cafés. Contact info@example.com.",
        evidence_by_id={},
        executed_providers={"duckduckgo_fallback"},
    )
    assert "UNVERIFIED_PLACES_CLAIM" in warnings2
    assert "PLACEHOLDER_CONTACT_REDACTED" in warnings2
    assert "info@example.com" not in bad_claim
