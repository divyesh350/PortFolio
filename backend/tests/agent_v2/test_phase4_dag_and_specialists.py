"""
File: test_phase4_dag_and_specialists.py
Description: Phase 4 tests for AF-04/AF-06/AF-11 (dynamic DAG validation, wave parallelism,
             Mezudion Hoodi pipeline, targeted replanning, direct transform node, and
             fail-closed swarm `_output_ok`).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import BaseModel

from app.core.utils import AccountScope
from app.services.agent_runtime.broker import InMemoryReceiptStore, ToolDef, ToolRegistry
from app.services.agent_runtime.context_manager import ContextGrant, default_grant_for_role
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    LeadCandidate,
    ObservedField,
    ToolResult,
    WritePolicy,
)
from app.services.agent_runtime.domains.business import (
    render_pitch_draft,
    verify_business_candidates,
)
from app.services.agent_runtime.domains.workspace import compute_free_intervals
from app.services.agent_runtime.planning import (
    PlanNodeSpec,
    PlanSpec,
    PlanValidationError,
    execute_plan_dag,
    plan_targeted_replan,
    validate_plan_spec,
)
from app.services.agent_runtime.policy import PolicyContext, resolve_effective_policy
from app.services.swarm.runner import _output_ok
from app.services.swarm.types import SwarmStepPlan


class _QArgs(BaseModel):
    query: str


def _policy(text: str = "") -> PolicyContext:
    return PolicyContext(
        tenant_id="t1",
        owner_id="u1",
        effective_policy=resolve_effective_policy(server_default=WritePolicy(), user_text=text),
    )


def test_plan_validator_rejects_cycles_depth_and_capability_escalation() -> None:
    """AF-04: Reject cycles, unknown deps, depth overflow, and denied/ungranted capabilities."""
    pol = WritePolicy()
    cyclic = PlanSpec(
        plan_id="p-cyc",
        objective="Cyclic test",
        nodes=[
            PlanNodeSpec(key="a", objective="A", deliverable="A", depends_on=["b"]),
            PlanNodeSpec(key="b", objective="B", deliverable="B", depends_on=["a"]),
        ],
    )
    with pytest.raises(PlanValidationError, match="cycle"):
        validate_plan_spec(cyclic, parent_policy=pol)

    deep = PlanSpec(
        plan_id="p-deep",
        objective="Too deep",
        nodes=[PlanNodeSpec(key="a", objective="A", deliverable="A", depth=2)],
    )
    with pytest.raises(PlanValidationError, match="depth"):
        validate_plan_spec(deep, parent_policy=pol, max_depth=1)

    escalated = PlanSpec(
        plan_id="p-esc",
        objective="Escalate",
        nodes=[
            PlanNodeSpec(
                key="a",
                objective="A",
                deliverable="A",
                required_capabilities=["gmail.send"],
            )
        ],
    )
    with pytest.raises(PlanValidationError, match="outside parent grant"):
        validate_plan_spec(
            escalated,
            parent_policy=pol,
            parent_allowed_capabilities=frozenset({"web.search"}),
        )


@pytest.mark.asyncio
async def test_mezudion_hoodi_dag_runs_parallel_discovery_direct_pitch_and_zero_outreach() -> None:
    """AF-04/AF-11: Wave 1 runs parallel discovery, Wave 2 verifies, Wave 3 drafts directly."""
    reg = ToolRegistry()
    active = 0
    max_active = 0

    async def _search(_ctx: Any, args: BaseModel) -> ToolResult:
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.03)
        active -= 1
        ev = EvidenceRef(
            evidence_id=f"ev-{args.query}",  # type: ignore[attr-defined]
            source_kind="web",
            source_title=f"Check {args.query}",  # type: ignore[attr-defined]
            source_url="https://search.example.in/check",
            observed_at=datetime.now(UTC).isoformat(),
            excerpt=f"Salon listing check for {args.query}",  # type: ignore[attr-defined]
            provider="tavily",
        )
        return ToolResult(
            call_id="s",
            tool="web_search",
            status="ok",
            data={"q": args.query},  # type: ignore[attr-defined]
            evidence=[ev],
            provider="tavily",
        )

    reg.register(
        ToolDef(
            name="web_search",
            description="Search public web",
            args_model=_QArgs,
            risk="read",
            capability="web.search",
            handler=_search,
            tags=("search", "salon", "hoodi"),
        )
    )

    plan = PlanSpec(
        plan_id="mezudion-hoodi",
        strategy="parallel_plan",
        objective="find salon and spa in hoodi without website and draft pitch don't contact them yet",
        nodes=[
            PlanNodeSpec(
                key="disc_a",
                role_label="discovery_salons",
                objective="search hoodi salons",
                deliverable="Salon list",
                required_capabilities=["web.search"],
                execution_mode="react",
            ),
            PlanNodeSpec(
                key="disc_b",
                role_label="discovery_spas",
                objective="search hoodi spas",
                deliverable="Spa list",
                required_capabilities=["web.search"],
                execution_mode="react",
            ),
            PlanNodeSpec(
                key="verify",
                role_label="lead_verifier",
                objective="search verify websites",
                deliverable="Verified leads",
                required_capabilities=["web.search"],
                depends_on=["disc_a", "disc_b"],
                execution_mode="react",
            ),
            PlanNodeSpec(
                key="pitch",
                role_label="pitch_writer",
                objective="Draft personalized pitches without contacting.",
                deliverable="Draft pitch text",
                depends_on=["verify"],
                execution_mode="direct",
            ),
        ],
    )

    def _react_factory(node: PlanNodeSpec, deps: dict[str, dict[str, Any]]) -> Any:
        async def _decide(state: dict[str, Any]) -> dict[str, Any]:
            if state.get("step_count", 0) == 0:
                return {
                    "outcome": "tool",
                    "pending_calls": [
                        {
                            "call_id": f"{node.key}-1",
                            "name": "web_search",
                            "arguments": {"query": node.key},
                        }
                    ],
                }
            return {"outcome": "final", "final_text": f"{node.key} verified ({len(deps)} deps)"}

        return _decide

    async def _direct(
        node: PlanNodeSpec, deps: dict[str, dict[str, Any]], grant: ContextGrant
    ) -> str:
        assert grant.allow_raw_history is False
        draft = render_pitch_draft(
            "Glow Studio Hoodi", ["4.6 rating", "No official site confirmed"]
        )
        assert draft["status"] == "draft_only_not_sent"
        return str(draft["draft"])

    result = await execute_plan_dag(
        plan,
        run_id="run-hoodi",
        conversation_id="conv-1",
        policy_ctx=_policy(plan.objective),
        parent_grant=default_grant_for_role("research").model_copy(
            update={"allowed_sources": frozenset({"evidence", "dependencies"})}
        ),
        registry=reg,
        receipts=InMemoryReceiptStore(),
        react_decide_factory=_react_factory,
        direct_node_fn=_direct,
        parent_allowed_capabilities=frozenset({"web.search"}),
    )
    assert result.status == "complete"
    assert max_active == 2
    assert result.waves_executed == 3
    assert result.outcomes["pitch"].tool_calls_used == 0
    assert "not_sent" not in result.outcomes["pitch"].summary  # clean draft body only


def test_targeted_replan_preserves_verified_nodes_and_caps_replans() -> None:
    """AF-04: Replanning retains verified nodes and raises once max_replans exhausted."""
    plan = PlanSpec(
        plan_id="p-rep",
        objective="Compare providers",
        max_replans=1,
        nodes=[
            PlanNodeSpec(key="p1", objective="P1", deliverable="P1"),
            PlanNodeSpec(key="p2", objective="P2", deliverable="P2"),
        ],
    )
    revised = plan_targeted_replan(
        plan,
        verified_node_keys={"p1"},
        replacement_nodes=[PlanNodeSpec(key="p2_retry", objective="P2 retry", deliverable="P2")],
        rationale="Source timeout on p2",
    )
    assert revised.plan_revision == 2
    assert [n.key for n in revised.nodes] == ["p1", "p2_retry"]

    with pytest.raises(PlanValidationError, match="Replan limit"):
        plan_targeted_replan(revised, verified_node_keys={"p1"}, replacement_nodes=[])


def test_business_lead_verification_requires_two_independent_checks() -> None:
    """AF-17: One check downgrades `no_site_found` to `unverified`."""
    now_iso = datetime.now(UTC).isoformat()
    ev1 = EvidenceRef(
        evidence_id="e1",
        source_kind="web",
        source_title="Check 1",
        observed_at=now_iso,
        provider="tavily",
    )
    ev2 = EvidenceRef(
        evidence_id="e2",
        source_kind="web",
        source_title="Check 2",
        observed_at=now_iso,
        provider="google_places",
    )
    one_check = LeadCandidate(
        candidate_id="c1",
        name=ObservedField(value="Aura Salon", evidence_ids=["e1"], status="verified"),
        category=ObservedField(value="salon", evidence_ids=["e1"], status="verified"),
        address=ObservedField(value="Hoodi", evidence_ids=["e1"], status="verified"),
        website_status="no_site_found",
        website_checks=["e1"],
        location_match=True,
        category_match=True,
    )
    assert verify_business_candidates([one_check], {"e1": ev1})[0].website_status == "unverified"

    two_checks = one_check.model_copy(update={"website_checks": ["e1", "e2"]})
    assert (
        verify_business_candidates([two_checks], {"e1": ev1, "e2": ev2})[0].website_status
        == "no_site_found"
    )


def test_workspace_free_intervals_computes_conflict_free_slot() -> None:
    """AF-18: Calendar read helper returns accurate non-overlapping study intervals."""
    slots = compute_free_intervals(
        day_start=datetime(2026, 12, 30, 9, 0, tzinfo=UTC),
        day_end=datetime(2026, 12, 30, 13, 0, tzinfo=UTC),
        busy_intervals=[
            (
                datetime(2026, 12, 30, 10, 0, tzinfo=UTC),
                datetime(2026, 12, 30, 11, 30, tzinfo=UTC),
            )
        ],
        min_minutes=45,
    )
    assert len(slots) == 2


@pytest.mark.asyncio
async def test_swarm_output_ok_fails_closed_on_verifier_exception(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AF-07: Verifier exception must return False — never accept via length >= 40."""
    from app.services.decision.engine import decision_engine
    from app.services.decision.types import DecisionSettings

    async def _boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("decision service offline")

    monkeypatch.setattr(decision_engine, "evaluate_output_check", _boom)
    ok = await _output_ok(
        None,  # type: ignore[arg-type]
        None,
        scope=AccountScope(tenant_id="t1", owner_id="u1"),
        step=SwarmStepPlan(
            key="s1",
            agent_id="research",
            objective="Verify",
            brief="Verify",
            output_format="text",
            done_when="Cited facts",
            depends_on=(),
        ),
        output="This is a very long unverified response that definitely exceeds forty characters.",
        sources=[],
        settings=DecisionSettings(),
    )
    assert ok is False
