"""
File: swarm_bridge.py
Description: Thin compatibility adapter mapping legacy `SwarmPlan` into canonical
             `agent_runtime` `PlanSpec`, DAG execution, verification, and synthesis (Phase 8E).

Responsibilities:
    - Convert `SwarmPlan` / `SwarmStepPlan` into typed `PlanSpec` / `PlanNodeSpec`.
    - Delegate execution to `execute_plan_dag()` and final reply merging to
      `synthesize_verified_results()` so zero new orchestration logic enters `swarm/*`.
    - Preserve backward-compatible `(outputs, failures, reply)` return shapes for
      `/api/jarvis/swarms` and in-flight task draining.

Dependencies:
    - app.services.agent_runtime.{broker,context_manager,contracts,planning,policy,synthesizer,verifier}

Used by:
    - app.services.swarm.runner (when `agent_v2_enabled()` is True)
    - tests/agent_v2/test_phase8de_specialist_and_swarm_bridge.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from typing import Any

from app.services.agent_runtime.broker import ReceiptStore, ToolRegistry
from app.services.agent_runtime.context_manager import ContextGrant, default_grant_for_role
from app.services.agent_runtime.contracts import EvidenceRef, WritePolicy
from app.services.agent_runtime.planning.executor import (
    DirectNodeFn,
    NodeDecideFactory,
    execute_plan_dag,
)
from app.services.agent_runtime.planning.planner import PlanNodeSpec, PlanSpec
from app.services.agent_runtime.policy import PolicyContext
from app.services.agent_runtime.synthesizer import SynthesisOutput, synthesize_verified_results
from app.services.agent_runtime.verifier import SpecialistResult, verify_specialist_result
from app.services.swarm.types import SwarmPlan

_AGENT_TO_CAPS: dict[str, list[str]] = {
    "research": ["web.search", "web.extract"],
    "life_os": ["life_os.tasks.read", "life_os.habits.read", "life_os.goals.read"],
    "obsidian": ["knowledge.vault.search"],
    "workspace": ["workspace.calendar.read"],
    "gmail": ["comms.inbox.read"],
    "strategy": ["life_os.tasks.read", "web.search"],
    "conversation": [],
    "auto": ["web.search"],
}


def swarm_plan_to_plan_spec(plan: SwarmPlan, *, plan_id: str) -> PlanSpec:
    """Convert a legacy read-only `SwarmPlan` into a canonical V2 `PlanSpec`."""
    nodes = [
        PlanNodeSpec(
            key=step.key,
            role_label=step.agent_id,
            objective=step.objective,
            deliverable=step.output_format,
            done_when=step.done_when,
            execution_mode="direct" if step.agent_id == "conversation" else "react",
            required_capabilities=_AGENT_TO_CAPS.get(step.agent_id, ["web.search"]),
            depends_on=list(step.depends_on),
            constraints=list(plan.prohibitions),
            is_read_only=True,
        )
        for step in plan.steps
    ]
    return PlanSpec(
        plan_id=plan_id,
        strategy="parallel_plan" if len(nodes) > 1 else "plan",
        objective=plan.prompt,
        rationale="Swarm compatibility adapter delegated to unified agent_runtime DAG.",
        nodes=nodes,
    )


async def execute_swarm_via_v2_dag(
    plan: SwarmPlan,
    *,
    run_id: str,
    conversation_id: str,
    policy_ctx: PolicyContext,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    react_decide_factory: NodeDecideFactory,
    direct_node_fn: DirectNodeFn,
    synth_generate: Any | None = None,
    require_evidence: bool = False,
) -> tuple[dict[str, str], dict[str, str], SynthesisOutput]:
    """Execute a `SwarmPlan` on the unified V2 DAG + verifier + evidence synthesizer."""
    spec = swarm_plan_to_plan_spec(plan, plan_id=run_id)
    parent_grant: ContextGrant = default_grant_for_role("research", purpose="swarm_compat")
    exec_result = await execute_plan_dag(
        spec,
        run_id=run_id,
        conversation_id=conversation_id,
        policy_ctx=policy_ctx,
        parent_grant=parent_grant,
        registry=registry,
        receipts=receipts,
        react_decide_factory=react_decide_factory,
        direct_node_fn=direct_node_fn,
    )
    ev_models = {k: EvidenceRef.model_validate(v) for k, v in exec_result.evidence_by_id.items()}
    outputs: dict[str, str] = {}
    failures: dict[str, str] = {}
    spec_results: list[SpecialistResult] = []
    verdicts = {}
    for key, out in exec_result.outcomes.items():
        if out.status in {"complete", "partial"} and out.summary:
            outputs[key] = out.summary
        else:
            failures[key] = out.error_code or out.status
        sr = SpecialistResult(
            task_id=key,
            status=(
                "complete"
                if out.status == "complete"
                else "partial"
                if out.status == "partial"
                else "failed"
            ),
            summary=out.summary,
            evidence_ids=sorted(out.evidence_by_id.keys()),
        )
        spec_results.append(sr)
        verdicts[key] = await verify_specialist_result(
            sr,
            evidence_by_id=ev_models,
            executed_providers={str(e.provider or "") for e in ev_models.values()},
            policy=WritePolicy.model_validate(policy_ctx.effective_policy.model_dump()),
            require_evidence=require_evidence,
        )

    synth = await synthesize_verified_results(
        original_request=plan.prompt,
        results=spec_results,
        verdicts=verdicts,
        evidence_by_id=ev_models,
        executed_providers={str(e.provider or "") for e in ev_models.values()},
        prohibitions=list(plan.prohibitions),
        generate=synth_generate,
    )
    return outputs, failures, synth
