"""
File: executor.py
Description: Wave-based DAG executor running dynamic direct or ReAct specialist nodes (AF-04, AF-11).

Responsibilities:
    - Execute independent nodes within each topological wave concurrently (bounded semaphore).
    - Pass ONLY narrowed ContextGrant, allowed capability subset, and verified upstream
      dependency outputs into each worker (never raw sibling transcripts).
    - Preserve verified prior nodes across targeted global replans and enforce global
      parent tool-call budgets.

Dependencies:
    - asyncio
    - app.services.agent_runtime.{broker,context_manager,planning.planner,react_subgraph}

Used by:
    - agent_runtime/planning/__init__.py
    - tests/agent_v2/test_phase4_dag_and_specialists.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from app.services.agent_runtime.broker import ReceiptStore, ToolRegistry
from app.services.agent_runtime.context_manager import ContextGrant, default_grant_for_role
from app.services.agent_runtime.planning.planner import (
    PlanNodeSpec,
    PlanSpec,
    topological_waves,
    validate_plan_spec,
)
from app.services.agent_runtime.policy import PolicyContext
from app.services.agent_runtime.react_subgraph import ReactState, run_react_subgraph


@dataclass(slots=True)
class NodeOutcome:
    """Typed completion record for one executed PlanNodeSpec."""

    key: str
    role_label: str
    status: Literal["complete", "partial", "failed", "blocked", "skipped"]
    summary: str
    evidence_by_id: dict[str, dict[str, Any]] = field(default_factory=dict)
    tool_calls_used: int = 0
    error_code: str | None = None
    warnings: list[str] = field(default_factory=list)


@dataclass(slots=True)
class PlanExecutionResult:
    """Aggregated outcome across all waves of a PlanSpec."""

    plan_id: str
    plan_revision: int
    status: Literal["complete", "partial", "failed"]
    outcomes: dict[str, NodeOutcome] = field(default_factory=dict)
    evidence_by_id: dict[str, dict[str, Any]] = field(default_factory=dict)
    total_tool_calls_used: int = 0
    waves_executed: int = 0
    failed_keys: list[str] = field(default_factory=list)


NodeDecideFactory = Callable[
    [PlanNodeSpec, dict[str, dict[str, Any]]],
    Callable[[ReactState], Awaitable[dict[str, Any]]],
]
DirectNodeFn = Callable[[PlanNodeSpec, dict[str, dict[str, Any]], ContextGrant], Awaitable[str]]


def _narrow_grant_for_node(parent_grant: ContextGrant, node: PlanNodeSpec) -> ContextGrant:
    child_sources = frozenset(node.context_sources)
    candidate = default_grant_for_role("general", purpose=node.role_label).model_copy(
        update={
            "allowed_sources": child_sources,
            "allow_raw_history": False,
        }
    )
    return parent_grant.narrow(candidate)


async def execute_plan_dag(
    plan: PlanSpec,
    *,
    run_id: str,
    conversation_id: str,
    policy_ctx: PolicyContext,
    parent_grant: ContextGrant,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    react_decide_factory: NodeDecideFactory,
    direct_node_fn: DirectNodeFn,
    parent_allowed_capabilities: frozenset[str] | None = None,
    connected_connectors: frozenset[str] | None = None,
    prior_outcomes: dict[str, NodeOutcome] | None = None,
    max_concurrency: int = 4,
    free_only: bool = True,
    check_cancel: Callable[[], Awaitable[None]] | None = None,
    db: Any = None,
    redis: Any = None,
    checkpointer: Any | None = None,
) -> PlanExecutionResult:
    """Validate and execute all unverified DAG nodes wave-by-wave with global budgets."""
    validate_plan_spec(
        plan,
        parent_policy=policy_ctx.effective_policy,
        parent_allowed_capabilities=parent_allowed_capabilities,
    )
    waves = topological_waves(plan)
    outcomes: dict[str, NodeOutcome] = dict(prior_outcomes or {})
    combined_ev: dict[str, dict[str, Any]] = {}
    for prev in outcomes.values():
        combined_ev.update(prev.evidence_by_id)
    total_tools_used = sum(o.tool_calls_used for o in outcomes.values())
    sem = asyncio.Semaphore(max(1, max_concurrency))
    failed_keys: list[str] = []
    waves_executed = 0

    async def _run_node(node: PlanNodeSpec, budget_slice: int) -> NodeOutcome:
        if node.key in outcomes and outcomes[node.key].status == "complete":
            return outcomes[node.key]
        # Skip downstream node if any upstream dependency did not verify cleanly.
        unmet = [
            dep
            for dep in node.depends_on
            if dep not in outcomes or outcomes[dep].status not in {"complete", "partial"}
        ]
        if unmet:
            return NodeOutcome(
                key=node.key,
                role_label=node.role_label,
                status="skipped",
                summary=f"Skipped because upstream dependencies failed: {', '.join(unmet)}",
                error_code="DEPENDENCY_FAILED",
            )

        dep_payload = {
            dep: {
                "status": outcomes[dep].status,
                "summary": outcomes[dep].summary,
                "evidenceIds": sorted(outcomes[dep].evidence_by_id.keys()),
            }
            for dep in node.depends_on
        }
        dep_evidence: dict[str, dict[str, Any]] = {}
        for dep in node.depends_on:
            dep_evidence.update(outcomes[dep].evidence_by_id)

        child_grant = _narrow_grant_for_node(parent_grant, node)
        async with sem:
            if check_cancel is not None:
                await check_cancel()
            if node.execution_mode == "direct":
                text = await direct_node_fn(node, dep_payload, child_grant)
                return NodeOutcome(
                    key=node.key,
                    role_label=node.role_label,
                    status="complete" if text.strip() else "failed",
                    summary=text.strip(),
                    evidence_by_id=dep_evidence,
                    tool_calls_used=0,
                    error_code=None if text.strip() else "EMPTY_DIRECT_OUTPUT",
                )

            allowed_caps = (
                frozenset(node.required_capabilities)
                if node.required_capabilities
                else parent_allowed_capabilities
            )
            decide_fn = react_decide_factory(node, dep_payload)
            res = await run_react_subgraph(
                run_id=run_id,
                task_id=f"{plan.plan_id}:{node.key}",
                conversation_id=conversation_id,
                tenant_id=policy_ctx.tenant_id,
                owner_id=policy_ctx.owner_id,
                objective=node.objective,
                instructions=(
                    f"Role: {node.role_label}\nDeliverable: {node.deliverable}\n"
                    f"Done when: {node.done_when}"
                ),
                constraints=node.constraints,
                success_criteria=[node.done_when],
                registry=registry,
                receipts=receipts,
                policy_ctx=policy_ctx,
                grant=child_grant,
                decide_fn=decide_fn,
                initial_evidence=dep_evidence,
                allowed_capabilities=allowed_caps,
                connected_connectors=connected_connectors,
                free_only=free_only,
                max_steps=node.max_steps,
                max_tool_calls=min(node.max_tool_calls, budget_slice),
                check_cancel=check_cancel,
                db=db,
                redis=redis,
                checkpointer=checkpointer,
            )
            mapped_status: Literal["complete", "partial", "failed", "blocked", "skipped"] = (
                "complete"
                if res.status == "complete"
                else "partial"
                if res.status == "partial"
                else "blocked"
                if res.status == "blocked"
                else "failed"
            )
            return NodeOutcome(
                key=node.key,
                role_label=node.role_label,
                status=mapped_status,
                summary=res.reply,
                evidence_by_id=res.evidence_by_id,
                tool_calls_used=res.tool_calls_used,
                error_code=res.error_code,
                warnings=res.warnings,
            )

    for wave in waves:
        pending = [
            n for n in wave if not (n.key in outcomes and outcomes[n.key].status == "complete")
        ]
        if not pending:
            continue
        waves_executed += 1
        remaining_global = max(0, plan.total_tool_budget - total_tools_used)
        per_node_budget = remaining_global // max(1, len(pending)) if remaining_global > 0 else 0
        # Serialize wave when a shared SQLAlchemy AsyncSession is present.
        if db is not None or len(pending) == 1:
            wave_results = [await _run_node(n, per_node_budget) for n in pending]
        else:
            wave_results = list(
                await asyncio.gather(*(_run_node(n, per_node_budget) for n in pending))
            )
        for out in wave_results:
            outcomes[out.key] = out
            combined_ev.update(out.evidence_by_id)
            total_tools_used += out.tool_calls_used
            if out.status in {"failed", "blocked", "skipped"}:
                failed_keys.append(out.key)

    all_complete = all(
        n.key in outcomes and outcomes[n.key].status == "complete" for n in plan.nodes
    )
    any_usable = any(
        n.key in outcomes and outcomes[n.key].status in {"complete", "partial"} for n in plan.nodes
    )
    overall: Literal["complete", "partial", "failed"] = (
        "complete" if all_complete else "partial" if any_usable else "failed"
    )
    return PlanExecutionResult(
        plan_id=plan.plan_id,
        plan_revision=plan.plan_revision,
        status=overall,
        outcomes=outcomes,
        evidence_by_id=combined_ev,
        total_tool_calls_used=total_tools_used,
        waves_executed=waves_executed,
        failed_keys=failed_keys,
    )
