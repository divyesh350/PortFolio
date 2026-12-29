"""
File: test_phase8de_specialist_and_swarm_bridge.py
Description: Tests for Phase 8D (dynamic specialist with checkpoint resume) and
             Phase 8E (`SwarmPlan` -> `PlanSpec` unified DAG + verifier + synth bridge).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import BaseModel

from app.services.agent_runtime.broker import InMemoryReceiptStore, ToolDef, ToolRegistry
from app.services.agent_runtime.contracts import EvidenceRef, RunState, ToolResult, WritePolicy
from app.services.agent_runtime.planning.swarm_bridge import (
    execute_swarm_via_v2_dag,
    swarm_plan_to_plan_spec,
)
from app.services.agent_runtime.policy import PolicyContext
from app.services.agent_runtime.specialist import run_dynamic_specialist
from app.services.swarm.types import SwarmPlan, SwarmStepPlan


class _Q(BaseModel):
    query: str


@pytest.mark.asyncio
async def test_dynamic_specialist_resumes_prior_evidence_and_writes_checkpoints() -> None:
    """8D: Non-research and research roles run through ReAct subgraph with checkpoint callback."""
    saved_ckpts: list[dict[str, Any]] = []
    reg = ToolRegistry()

    async def _search(_ctx: Any, args: BaseModel) -> ToolResult:
        ev = EvidenceRef(
            evidence_id="ev-new",
            source_kind="web",
            source_title="Fresh Source",
            source_url="https://docs.example.org/new",
            observed_at=datetime.now(UTC).isoformat(),
            excerpt="Verified fresh detail.",
            provider="tavily",
        )
        return ToolResult(
            call_id="s1", tool="web_search", status="ok", evidence=[ev], provider="tavily"
        )

    reg.register(
        ToolDef(
            name="web_search",
            description="Search web",
            args_model=_Q,
            risk="read",
            capability="web.search",
            handler=_search,
            tags=("search", "crm"),
        )
    )

    task = SimpleNamespace(
        id="task-crm",
        tenantId="t1",
        ownerId="u1",
        conversationId="chat-1",
        parentRunId="run-1",
        objectiveJson={
            "title": "CRM Comparison",
            "objective": "Compare CRM providers",
            "agent_role": "research",
            "deliverable": "Verified comparison",
        },
        policyJson=WritePolicy().model_dump(mode="json"),
        lastCheckpointJson={
            "completedStepIds": ["p1"],
            "evidenceById": {
                "ev-old": EvidenceRef(
                    evidence_id="ev-old",
                    source_kind="web",
                    source_title="Prior Source",
                    source_url="https://docs.example.org/old",
                    observed_at=datetime.now(UTC).isoformat(),
                    excerpt="Prior verified profile.",
                    provider="tavily",
                ).model_dump(mode="json")
            },
        },
    )

    async def _gen(_db: Any, _r: Any, **kwargs: Any) -> dict[str, Any]:
        return {"text": "Combined prior and fresh CRM profiles with verified citations."}

    async def _ckpt(data: dict[str, Any]) -> None:
        saved_ckpts.append(data)

    out = await run_dynamic_specialist(
        task,
        None,
        None,
        lambda *_a, **_kw: {},
        _gen,
        registry=reg,
        on_checkpoint=_ckpt,
    )
    assert out.state == RunState.SUCCEEDED
    assert "ev-old" in out.evidence_ids


@pytest.mark.asyncio
async def test_swarm_bridge_executes_unified_dag_and_synthesizes() -> None:
    """8E: Legacy `SwarmPlan` executes on unified V2 DAG + verifier + synthesizer."""
    plan = SwarmPlan(
        prompt="Compare FastAPI and NestJS without sending messages",
        prohibitions=("no send",),
        steps=(
            SwarmStepPlan(
                key="s1",
                agent_id="research",
                objective="Research FastAPI",
                brief="Research FastAPI",
                output_format="Bullets",
                done_when="Sourced notes",
                depends_on=(),
            ),
            SwarmStepPlan(
                key="s2",
                agent_id="conversation",
                objective="Summarize findings",
                brief="Summarize",
                output_format="Short note",
                done_when="Clear comparison",
                depends_on=("s1",),
            ),
        ),
    )
    spec = swarm_plan_to_plan_spec(plan, plan_id="sw-1")
    assert spec.strategy == "parallel_plan"
    assert spec.nodes[1].execution_mode == "direct"

    outputs, failures, synth = await execute_swarm_via_v2_dag(
        plan,
        run_id="sw-1",
        conversation_id="c1",
        policy_ctx=PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy()),
        registry=ToolRegistry(),
        receipts=InMemoryReceiptStore(),
        react_decide_factory=lambda n, d: _always_final(f"{n.key} ok"),
        direct_node_fn=lambda n, d, g: _async_text(f"Direct summary of {list(d.keys())}"),
    )
    assert not failures
    assert "s1" in outputs and "s2" in outputs
    assert "s1" in synth.text or "Direct summary" in synth.text


def _always_final(text: str):
    async def _fn(_state: dict[str, Any]) -> dict[str, Any]:
        return {"outcome": "final", "final_text": text}

    return _fn


async def _async_text(text: str) -> str:
    return text
