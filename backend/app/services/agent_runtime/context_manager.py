"""
File: context_manager.py
Description: Role-based, least-context packet assembler and manifest builder (AF-05).

Responsibilities:
    - Enforce `ContextGrant` least-privilege scoping so specialists never see unrelated
      personal data (e.g., research cannot read private finance/mail memory).
    - Compute per-call input budgets as `min(role_cap, task_budget, model_window - output - margin)`
      and re-budget cleanly when provider fallback selects a smaller model window.
    - Reuse token estimation, atomic JSON packing, and untrusted-data isolation from
      `neural/context_assembler.py` (no duplicate budgeting logic).
    - Emit privacy-safe `ContextManifest` counts/IDs with zero raw sensitive content.

Dependencies:
    - pydantic
    - app.services.agent_runtime.contracts
    - app.services.neural.context_assembler

Used by:
    - agent_runtime/{context,react_subgraph,specialist,run_service,synthesizer}.py
    - tests/agent_v2/test_phase1_context_and_interp.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.contracts import WritePolicy
from app.services.neural.context_assembler import (
    SAFETY_MARGIN_TOKENS,
    _fit_json_list_atomically,
    estimate_tokens,
    wrap_untrusted_data,
)

AgentContextRole = Literal[
    "lead_interpret",
    "lead_plan",
    "react_step",
    "research",
    "career",
    "browser",
    "life_os",
    "developer",
    "business",
    "workspace",
    "comms",
    "knowledge",
    "evaluator",
    "synthesizer",
    "general",
]

ContextSourceKey = Literal[
    "facts",
    "rag",
    "vault",
    "history",
    "summary",
    "evidence",
    "dependencies",
    "active_tasks",
    "profile",
    "life_os_entities",
    "private_finance",
    "private_mail",
]

ALL_CONTEXT_SOURCES: frozenset[str] = frozenset(
    {
        "facts",
        "rag",
        "vault",
        "history",
        "summary",
        "evidence",
        "dependencies",
        "active_tasks",
        "profile",
        "life_os_entities",
        "private_finance",
        "private_mail",
    }
)


@dataclass(frozen=True, slots=True)
class RoleBudgetSpec:
    """Illustrative starting token allowances tuned via Phase 0 eval harness."""

    input_cap: int
    output_reserve: int


# Starting ranges aligned with PRD §5 budgeting table.
ROLE_TOKEN_BUDGETS: dict[str, RoleBudgetSpec] = {
    "lead_interpret": RoleBudgetSpec(input_cap=2_500, output_reserve=600),
    "lead_plan": RoleBudgetSpec(input_cap=5_000, output_reserve=1_500),
    "react_step": RoleBudgetSpec(input_cap=4_000, output_reserve=1_000),
    "research": RoleBudgetSpec(input_cap=6_000, output_reserve=1_500),
    "career": RoleBudgetSpec(input_cap=5_000, output_reserve=1_200),
    "browser": RoleBudgetSpec(input_cap=4_500, output_reserve=1_000),
    "life_os": RoleBudgetSpec(input_cap=4_000, output_reserve=1_000),
    "developer": RoleBudgetSpec(input_cap=5_500, output_reserve=1_200),
    "business": RoleBudgetSpec(input_cap=5_500, output_reserve=1_500),
    "workspace": RoleBudgetSpec(input_cap=4_000, output_reserve=1_000),
    "comms": RoleBudgetSpec(input_cap=4_500, output_reserve=1_200),
    "knowledge": RoleBudgetSpec(input_cap=5_000, output_reserve=1_200),
    "evaluator": RoleBudgetSpec(input_cap=4_000, output_reserve=800),
    "synthesizer": RoleBudgetSpec(input_cap=8_000, output_reserve=2_000),
    "general": RoleBudgetSpec(input_cap=4_000, output_reserve=1_000),
}

# Least-context default source grants by role (private finance/mail excluded unless granted).
ROLE_DEFAULT_SOURCES: dict[str, frozenset[str]] = {
    "lead_interpret": frozenset({"history", "summary", "active_tasks", "profile"}),
    "lead_plan": frozenset({"facts", "summary", "active_tasks", "evidence", "profile"}),
    "react_step": frozenset({"history", "summary", "evidence", "active_tasks", "facts"}),
    "research": frozenset({"evidence", "dependencies"}),
    "career": frozenset({"profile", "evidence", "dependencies"}),
    "browser": frozenset({"evidence", "dependencies", "profile"}),
    "life_os": frozenset({"life_os_entities", "evidence", "dependencies"}),
    "developer": frozenset({"evidence", "dependencies"}),
    "business": frozenset({"evidence", "dependencies", "profile"}),
    "workspace": frozenset({"life_os_entities", "evidence", "dependencies"}),
    "comms": frozenset({"private_mail", "evidence", "dependencies"}),
    "knowledge": frozenset({"vault", "rag", "facts", "evidence", "dependencies"}),
    "evaluator": frozenset({"evidence", "dependencies"}),
    "synthesizer": frozenset({"evidence", "dependencies", "summary"}),
    "general": frozenset({"evidence", "dependencies", "summary"}),
}

_SENSITIVE_TAG_TO_SOURCE: dict[str, str] = {
    "finance": "private_finance",
    "private_finance": "private_finance",
    "billing": "private_finance",
    "mail": "private_mail",
    "gmail": "private_mail",
    "private_mail": "private_mail",
    "email": "private_mail",
}


class ContextGrant(BaseModel):
    """Explicit least-privilege context scope; children can only narrow parent grants."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    role: AgentContextRole = "general"
    purpose: str = "task_execution"
    allowed_sources: frozenset[str] = Field(default_factory=frozenset)
    max_input_tokens: int | None = Field(default=None, ge=512, le=128_000)
    max_output_tokens: int | None = Field(default=None, ge=128, le=16_000)
    allow_raw_history: bool = False

    def narrow(self, child: ContextGrant) -> ContextGrant:
        """Intersect parent and child grants so a delegated worker never widens access."""
        allowed = self.allowed_sources & child.allowed_sources
        max_in = (
            min(self.max_input_tokens, child.max_input_tokens)
            if self.max_input_tokens and child.max_input_tokens
            else (child.max_input_tokens or self.max_input_tokens)
        )
        max_out = (
            min(self.max_output_tokens, child.max_output_tokens)
            if self.max_output_tokens and child.max_output_tokens
            else (child.max_output_tokens or self.max_output_tokens)
        )
        return ContextGrant(
            role=child.role,
            purpose=child.purpose,
            allowed_sources=allowed,
            max_input_tokens=max_in,
            max_output_tokens=max_out,
            allow_raw_history=self.allow_raw_history and child.allow_raw_history,
        )


def default_grant_for_role(role: AgentContextRole, *, purpose: str = "task") -> ContextGrant:
    """Return canonical default ContextGrant for the given execution role."""
    spec = ROLE_TOKEN_BUDGETS.get(role, ROLE_TOKEN_BUDGETS["general"])
    sources = ROLE_DEFAULT_SOURCES.get(role, ROLE_DEFAULT_SOURCES["general"])
    return ContextGrant(
        role=role,
        purpose=purpose,
        allowed_sources=sources,
        max_input_tokens=spec.input_cap,
        max_output_tokens=spec.output_reserve,
        allow_raw_history=role in {"lead_interpret", "react_step"},
    )


class ContextManifest(BaseModel):
    """Privacy-safe telemetry metadata recording what entered a model call (never content)."""

    model_config = ConfigDict(extra="forbid")

    role: str
    purpose: str
    model_window: int
    output_reserve: int
    input_budget: int
    estimated_input_tokens: int
    mandatory_tokens: int
    included_sources: dict[str, int] = Field(default_factory=dict)
    excluded_sources: list[str] = Field(default_factory=list)
    included_evidence_ids: list[str] = Field(default_factory=list)
    tools_included: int = 0
    over_budget: bool = False
    mandatory_overflow: bool = False


class ContextBudgetError(ValueError):
    """Raised when mandatory request/policy/constraints exceed the selected model window."""


@dataclass(slots=True)
class ContextPacket:
    """Final scoped context payload ready for one `llm_router.call_llm` invocation."""

    as_of: str
    timezone: str
    instructions: str
    objective: str
    policy: dict[str, Any]
    sections: dict[str, Any] = field(default_factory=dict)
    tool_manifest: list[dict[str, Any]] = field(default_factory=list)
    manifest: ContextManifest | None = None

    def to_prompt_dict(self) -> dict[str, Any]:
        """Serialize safe scoped packet fields for runtime state/model assembly."""
        return {
            "asOf": self.as_of,
            "timezone": self.timezone,
            "instructions": self.instructions,
            "objective": self.objective,
            "policy": self.policy,
            **self.sections,
            "availableTools": self.tool_manifest,
            "manifest": self.manifest.model_dump(mode="json") if self.manifest else {},
        }


def _filter_by_domain_sensitivity(
    items: list[dict[str, Any]], allowed_sources: frozenset[str]
) -> tuple[list[dict[str, Any]], int]:
    """Drop items tagged with private finance/mail domains when not granted."""
    kept: list[dict[str, Any]] = []
    dropped = 0
    for item in items:
        domain = str(item.get("domain") or item.get("category") or item.get("sourceType") or "")
        sensitive_key = _SENSITIVE_TAG_TO_SOURCE.get(domain.strip().lower())
        if sensitive_key and sensitive_key not in allowed_sources:
            dropped += 1
            continue
        kept.append(item)
    return kept, dropped


def _compute_allowance(
    grant: ContextGrant, *, model_window: int, task_budget_tokens: int | None
) -> tuple[int, int]:
    """Return `(input_allowance, output_reserve)` respecting role, task, and model window."""
    spec = ROLE_TOKEN_BUDGETS.get(grant.role, ROLE_TOKEN_BUDGETS["general"])
    role_in = min(spec.input_cap, grant.max_input_tokens or spec.input_cap)
    out_reserve = min(spec.output_reserve, grant.max_output_tokens or spec.output_reserve)
    window_safe_out = max(256, min(out_reserve, max(256, model_window // 3)))
    window_in = max(512, model_window - window_safe_out - SAFETY_MARGIN_TOKENS)
    allowance = min(role_in, window_in)
    if task_budget_tokens is not None:
        allowance = min(allowance, max(512, int(task_budget_tokens)))
    return allowance, window_safe_out


def assemble_role_context(
    *,
    grant: ContextGrant,
    instructions: str,
    objective: str,
    policy: WritePolicy,
    constraints: list[str] | None = None,
    success_criteria: list[str] | None = None,
    tool_manifest: list[dict[str, Any]] | None = None,
    model_window: int = 32_768,
    task_budget_tokens: int | None = None,
    timezone_name: str = "Asia/Kolkata",
    now_utc: datetime | None = None,
    profile_summary: str = "",
    facts: list[dict[str, Any]] | None = None,
    rag_chunks: list[dict[str, Any]] | None = None,
    vault_hits: list[dict[str, Any]] | None = None,
    history: list[dict[str, str]] | None = None,
    summary: dict[str, Any] | None = None,
    evidence: list[dict[str, Any]] | None = None,
    dependencies: list[dict[str, Any]] | None = None,
    active_tasks: list[dict[str, Any]] | None = None,
    life_os_entities: list[dict[str, Any]] | None = None,
    private_finance: list[dict[str, Any]] | None = None,
    private_mail: list[dict[str, Any]] | None = None,
    strict_mandatory: bool = False,
) -> ContextPacket:
    """Build one least-context packet honoring grants, role caps, and mandatory reservations."""
    tz = ZoneInfo(timezone_name or "Asia/Kolkata")
    current = (now_utc or datetime.now(tz)).astimezone(tz)
    input_budget, output_reserve = _compute_allowance(
        grant, model_window=model_window, task_budget_tokens=task_budget_tokens
    )
    policy_dict = policy.model_dump(mode="json")
    bounded_tools = list(tool_manifest or [])
    mandatory_blob = json.dumps(
        {
            "instructions": instructions,
            "objective": objective,
            "policy": policy_dict,
            "constraints": list(constraints or []),
            "successCriteria": list(success_criteria or []),
            "tools": bounded_tools,
        },
        ensure_ascii=False,
        default=str,
    )
    mandatory_tokens = estimate_tokens(mandatory_blob)
    mandatory_overflow = mandatory_tokens > input_budget
    if mandatory_overflow and strict_mandatory:
        raise ContextBudgetError(
            f"Mandatory context ({mandatory_tokens} tokens) exceeds {grant.role} allowance "
            f"({input_budget} tokens); select a larger model or split the task."
        )

    remaining = max(0, input_budget - mandatory_tokens)
    sections: dict[str, Any] = {}
    if constraints:
        sections["constraints"] = list(constraints)
    if success_criteria:
        sections["successCriteria"] = list(success_criteria)

    included_counts: dict[str, int] = {}
    excluded_sources: list[str] = []
    evidence_ids: list[str] = []

    def _try_pack(name: str, items: list[dict[str, Any]] | None, share: float) -> None:
        nonlocal remaining
        if not items:
            return
        if name not in grant.allowed_sources:
            excluded_sources.append(name)
            return
        filtered, dropped = _filter_by_domain_sensitivity(items, grant.allowed_sources)
        if dropped:
            excluded_sources.append(f"{name}:sensitive_filtered({dropped})")
        if not filtered or remaining <= 32:
            if filtered:
                excluded_sources.append(f"{name}:budget")
            return
        alloc = max(32, min(remaining, int(remaining * share)))
        kept, used = _fit_json_list_atomically(filtered, budget_tokens=alloc, keep_latest=False)
        if kept:
            sections[name] = kept
            included_counts[name] = len(kept)
            remaining = max(0, remaining - used)
            if name == "evidence":
                evidence_ids.extend(
                    str(item.get("evidence_id") or item.get("evidenceId") or "")
                    for item in kept
                    if item.get("evidence_id") or item.get("evidenceId")
                )

    # Mandatory-adjacent priority: dependencies & evidence first, then domain data, then memory.
    _try_pack("dependencies", dependencies, 0.45)
    _try_pack("evidence", evidence, 0.55)
    _try_pack("life_os_entities", life_os_entities, 0.50)
    _try_pack("private_finance", private_finance, 0.40)
    _try_pack("private_mail", private_mail, 0.40)
    _try_pack("active_tasks", active_tasks, 0.30)
    _try_pack("facts", facts, 0.35)
    _try_pack("rag", rag_chunks, 0.30)
    _try_pack("vault", vault_hits, 0.25)

    if profile_summary.strip():
        if "profile" in grant.allowed_sources and remaining >= 40:
            cost = estimate_tokens(profile_summary)
            if cost <= remaining:
                sections["profile"] = profile_summary.strip()
                included_counts["profile"] = 1
                remaining -= cost
            else:
                excluded_sources.append("profile:budget")
        else:
            excluded_sources.append("profile")

    if summary:
        if "summary" in grant.allowed_sources and remaining >= 60:
            raw_sum = json.dumps(summary, ensure_ascii=False, default=str)
            cost = estimate_tokens(raw_sum)
            if cost <= remaining:
                sections["summary"] = wrap_untrusted_data(
                    "conversation_summary", raw_sum, max_chars=max(200, remaining * 3)
                )
                included_counts["summary"] = 1
                remaining -= cost
            else:
                excluded_sources.append("summary:budget")
        else:
            excluded_sources.append("summary")

    if history:
        if grant.allow_raw_history and "history" in grant.allowed_sources and remaining >= 48:
            kept_hist, used_hist = _fit_json_list_atomically(
                history, budget_tokens=remaining, keep_latest=True
            )
            if kept_hist:
                sections["thread"] = kept_hist
                included_counts["history"] = len(kept_hist)
                remaining = max(0, remaining - used_hist)
        else:
            excluded_sources.append("history")

    est_total = input_budget - remaining if not mandatory_overflow else mandatory_tokens
    manifest = ContextManifest(
        role=grant.role,
        purpose=grant.purpose,
        model_window=model_window,
        output_reserve=output_reserve,
        input_budget=input_budget,
        estimated_input_tokens=est_total,
        mandatory_tokens=mandatory_tokens,
        included_sources=included_counts,
        excluded_sources=sorted(set(excluded_sources)),
        included_evidence_ids=sorted(set(evidence_ids)),
        tools_included=len(bounded_tools),
        over_budget=mandatory_overflow or est_total > input_budget,
        mandatory_overflow=mandatory_overflow,
    )
    return ContextPacket(
        as_of=current.isoformat(),
        timezone=tz.key,
        instructions=instructions,
        objective=objective,
        policy=policy_dict,
        sections=sections,
        tool_manifest=bounded_tools,
        manifest=manifest,
    )
