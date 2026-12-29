"""
File: planner.py
Description: Dynamic DAG PlanSpec validation, wave scheduling, and targeted replanning (AF-04).

Responsibilities:
    - Model lead-authored execution plans (`direct` | `react` | `plan` | `parallel_plan`)
      with dynamic specialist roles (no hardcoded agent-per-API classes).
    - Validate acyclicity, dependency integrity, policy/capability subsetting, depth caps,
      and global turn budgets before persistence or dispatch.
    - Compute topological parallel execution waves and targeted replans that preserve
      already-verified sibling nodes.

Dependencies:
    - pydantic
    - app.services.agent_runtime.contracts

Used by:
    - agent_runtime/planning/executor.py
    - tests/agent_v2/test_phase4_dag_and_specialists.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from collections import deque
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.contracts import WritePolicy
from app.services.agent_runtime.policy import HARD_DENIED_CAPABILITIES

DEFAULT_MAX_NODES = 12
DEFAULT_MAX_REPLANS = 2
DEFAULT_MAX_DEPTH = 1


class PlanValidationError(ValueError):
    """Raised when a proposed PlanSpec fails structural, policy, or budget checks."""


class PlanNodeSpec(BaseModel):
    """Single dynamic task node executed either directly or via the shared ReAct subgraph."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=48)
    role_label: str = Field(default="specialist", min_length=1, max_length=64)
    objective: str = Field(min_length=1, max_length=2_000)
    deliverable: str = Field(min_length=1, max_length=1_000)
    done_when: str = Field(default="Deliverable answered with verified evidence.", max_length=400)
    execution_mode: Literal["direct", "react"] = "react"
    required_capabilities: list[str] = Field(default_factory=list)
    depends_on: list[str] = Field(default_factory=list)
    context_sources: list[str] = Field(default_factory=lambda: ["evidence", "dependencies"])
    constraints: list[str] = Field(default_factory=list)
    depth: int = Field(default=1, ge=0, le=3)
    max_steps: int = Field(default=6, ge=1, le=20)
    max_tool_calls: int = Field(default=8, ge=0, le=30)
    is_read_only: bool = True


class PlanSpec(BaseModel):
    """Lead-generated global execution DAG with explicit budgets and revision lineage."""

    model_config = ConfigDict(extra="forbid")

    plan_id: str = Field(min_length=1, max_length=96)
    goal_version: int = Field(default=1, ge=1)
    plan_revision: int = Field(default=1, ge=1)
    strategy: Literal["direct", "react", "plan", "parallel_plan"] = "plan"
    objective: str = Field(min_length=1, max_length=4_000)
    rationale: str = Field(default="", max_length=500)
    nodes: list[PlanNodeSpec] = Field(default_factory=list)
    max_replans: int = Field(default=DEFAULT_MAX_REPLANS, ge=0, le=5)
    total_tool_budget: int = Field(default=24, ge=0, le=120)


def _cap_allowed(cap: str, allowed_set: frozenset[str] | None) -> bool:
    low = cap.strip().lower()
    if low in HARD_DENIED_CAPABILITIES:
        return False
    if allowed_set is None:
        return True
    prefix = low.split(".", 1)[0]
    return low in allowed_set or prefix in allowed_set or f"{prefix}.*" in allowed_set


def validate_plan_spec(
    plan: PlanSpec,
    *,
    parent_policy: WritePolicy,
    parent_allowed_capabilities: frozenset[str] | None = None,
    max_nodes: int = DEFAULT_MAX_NODES,
    max_depth: int = DEFAULT_MAX_DEPTH,
) -> None:
    """Validate structure, DAG acyclicity, capability subset, depth, and policy compliance."""
    if not plan.nodes:
        if plan.strategy in {"plan", "parallel_plan"}:
            raise PlanValidationError("Complex plan strategies require at least one task node.")
        return
    if len(plan.nodes) > max_nodes:
        raise PlanValidationError(f"Plan exceeds max node cap ({len(plan.nodes)} > {max_nodes}).")

    denied = {c.strip().lower() for c in parent_policy.denied_capabilities}
    keys: set[str] = set()
    for node in plan.nodes:
        if node.key in keys:
            raise PlanValidationError(f"Duplicate plan node key: {node.key}")
        keys.add(node.key)
        if node.depth > max_depth:
            raise PlanValidationError(
                f"Node '{node.key}' exceeds max specialist depth ({node.depth} > {max_depth})."
            )
        if node.execution_mode == "direct" and node.required_capabilities:
            raise PlanValidationError(
                f"Direct node '{node.key}' must not request external tool capabilities."
            )
        for cap in node.required_capabilities:
            low = cap.strip().lower()
            if low in denied or low.split(".", 1)[0] in denied or low in HARD_DENIED_CAPABILITIES:
                raise PlanValidationError(f"Node '{node.key}' requests denied capability '{cap}'.")
            if not _cap_allowed(cap, parent_allowed_capabilities):
                raise PlanValidationError(
                    f"Node '{node.key}' requests capability '{cap}' outside parent grant."
                )

    for node in plan.nodes:
        for dep in node.depends_on:
            if dep == node.key:
                raise PlanValidationError(f"Node '{node.key}' cannot depend on itself.")
            if dep not in keys:
                raise PlanValidationError(f"Node '{node.key}' depends on unknown node '{dep}'.")

    # Cycle detection via topological wave builder.
    topological_waves(plan)


def topological_waves(plan: PlanSpec) -> list[list[PlanNodeSpec]]:
    """Group nodes into dependency-ordered waves safe for parallel execution."""
    by_key = {n.key: n for n in plan.nodes}
    indegree = {n.key: len(n.depends_on) for n in plan.nodes}
    children: dict[str, list[str]] = {n.key: [] for n in plan.nodes}
    for node in plan.nodes:
        for dep in node.depends_on:
            children[dep].append(node.key)

    ready = deque(sorted(k for k, deg in indegree.items() if deg == 0))
    waves: list[list[PlanNodeSpec]] = []
    visited = 0
    while ready:
        current_keys = list(ready)
        ready.clear()
        waves.append([by_key[k] for k in current_keys])
        visited += len(current_keys)
        next_ready: list[str] = []
        for k in current_keys:
            for ch in children[k]:
                indegree[ch] -= 1
                if indegree[ch] == 0:
                    next_ready.append(ch)
        for nk in sorted(next_ready):
            ready.append(nk)

    if visited != len(plan.nodes):
        raise PlanValidationError("Plan DAG contains a dependency cycle.")
    return waves


def plan_targeted_replan(
    current: PlanSpec,
    *,
    verified_node_keys: set[str],
    replacement_nodes: list[PlanNodeSpec],
    rationale: str = "",
) -> PlanSpec:
    """Create a revised plan preserving verified sibling nodes and capping replan count."""
    if current.plan_revision > current.max_replans:
        raise PlanValidationError(
            f"Replan limit reached ({current.plan_revision - 1}/{current.max_replans})."
        )
    preserved = [n for n in current.nodes if n.key in verified_node_keys]
    preserved_keys = {n.key for n in preserved}
    filtered_replacements = [n for n in replacement_nodes if n.key not in preserved_keys]
    return current.model_copy(
        update={
            "plan_revision": current.plan_revision + 1,
            "rationale": rationale[:500] or current.rationale,
            "nodes": [*preserved, *filtered_replacements],
        }
    )
