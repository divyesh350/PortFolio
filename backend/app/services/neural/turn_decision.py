"""
File: turn_decision.py
Description: Single typed turn-understanding decision consumed by routing, tool selection,
             background delegation, memory extraction, and response rendering.

Responsibilities:
    - Separate the lead conversation from optional background work.
    - Extract explicit prohibitions (no_apply, no_write, no_send_email, ack_only).
    - Extract structured job search constraints and constraint delta updates.
    - Extract ordinal comparison references (e.g. "compare the second and fourth").
    - Preserve explicit language choice independent of quoted source script.
    - Guarantee plain conversation and tutoring select zero unrelated tools.

Dependencies:
    - app.services.neural.intent
    - app.services.agent_registry
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.services.calendar_mutations import infer_mutation_agents, mutation_write_tools
from app.services.neural.intent import (
    classify_turn_intent,
    detect_language_preference,
    extract_comparison_ordinals,
    extract_done_override,
    extract_job_constraints,
    extract_prohibitions,
    hypothetical_schedule,
    is_ack_only_request,
    is_constraint_amendment,
    is_done_signal,
    is_durable_preference_request,
    is_job_search_request,
    is_learning_or_tutoring_prompt,
    is_profile_recall_question,
    is_stop_search_signal,
)

_ORDINAL_WORDS = {
    "first": 1,
    "second": 2,
    "third": 3,
    "fourth": 4,
    "fifth": 5,
    "sixth": 6,
    "seventh": 7,
    "eighth": 8,
    "ninth": 9,
    "tenth": 10,
}

_NO_TOOL_INTENTS = frozenset({"tutoring", "advice", "memory_input"})


@dataclass(frozen=True, slots=True)
class BackgroundPlanStep:
    """Structured bounded work step created from a compound user turn."""

    kind: str  # "Job Scout" | "Research" | "Assistant" | "Profile" | "Matching" | "Coaching"
    query: str
    constraints: dict[str, Any] = field(default_factory=dict)
    depends_on: tuple[str, ...] = ()
    allow_actions: bool = False


@dataclass(frozen=True, slots=True)
class TurnDecision:
    """Unified interpretation of a single user utterance."""

    primary_intent: str
    lead_prompt: str
    selected_agents: tuple[str, ...]
    selected_tools: tuple[str, ...]
    language_code: str
    language_instruction: str
    constraints: dict[str, Any] = field(default_factory=dict)
    prohibitions: tuple[str, ...] = ()
    referenced_ordinals: tuple[int, ...] = ()
    background_steps: tuple[BackgroundPlanStep, ...] = ()
    is_compound: bool = False
    is_constraint_update: bool = False
    keep_other_filters: bool = False
    ack_only_requested: bool = False
    done_signal: bool = False
    carried_pending_requests: tuple[str, ...] = ()
    is_stop_search: bool = False
    constraint_scope: str = "task_local"
    uncertainty: float = 0.0
    missing_info: tuple[str, ...] = ()
    routing_reason: str = "deterministic"


def resolve_ordinal_items(
    items: list[dict[str, Any]],
    ordinals: tuple[int, ...] | list[int],
) -> tuple[list[dict[str, Any]], list[int]]:
    """Resolve 1-based ordinal references strictly against persisted list order.

    Returns `(resolved_items, missing_ordinals)`. Never fabricates absent entries.
    """
    resolved: list[dict[str, Any]] = []
    missing: list[int] = []
    for pos in ordinals:
        idx = pos - 1
        if 0 <= idx < len(items):
            item = items[idx]
            resolved.append({**item, "_displayPosition": pos})
        else:
            missing.append(pos)
    return resolved, missing


def merge_job_constraints(
    previous: dict[str, Any] | None,
    delta: dict[str, Any],
    *,
    keep_other_filters: bool = True,
) -> dict[str, Any]:
    """Merge a constraint amendment onto previous active search constraints."""
    base = dict(previous or {}) if keep_other_filters else {}
    if delta.get("location") and delta.get("location") != "remote":
        base.pop("remoteOnly", None)
        base.pop("workMode", None)
    for key, val in delta.items():
        if val is None or val == "":
            continue
        base[key] = val
    # Switching to remote_only overrides conflicting city-only location constraint.
    if delta.get("workMode") == "remote" and delta.get("remoteOnly"):
        base["location"] = "remote"
        base["workMode"] = "remote"
        base["remoteOnly"] = True
    return base


def _extract_time_budget_minutes(prompt: str) -> int | None:
    m = re.search(r"\b(\d{1,3})\s*(?:min(?:ute)?s?|mins?)\b", prompt or "", re.I)
    if m:
        val = int(m.group(1))
        if 5 <= val <= 480:
            return val
    h = re.search(r"\b(\d{1,2})\s*(?:hr|hour)s?\b", prompt or "", re.I)
    if h:
        val = int(h.group(1)) * 60
        if 30 <= val <= 480:
            return val
    return None


def analyze_turn_request(
    prompt: str,
    *,
    requested_agent: str = "auto",
    previous_language: str | None = None,
    active_job_constraints: dict[str, Any] | None = None,
    ack_active: bool = False,
    pending_requests: tuple[str, ...] | list[str] = (),
    carried_prohibitions: tuple[str, ...] | list[str] = (),
) -> TurnDecision:
    """Produce a single typed `TurnDecision` for the turn."""
    clean = (prompt or "").strip()
    lang_code, lang_instruction = detect_language_preference(clean, previous_language)
    base_prohibitions = list(extract_prohibitions(clean))
    for carried in carried_prohibitions:
        if carried and carried not in base_prohibitions:
            base_prohibitions.append(carried)
    if (
        isinstance(active_job_constraints, dict)
        and active_job_constraints.get("noApply")
        and "no_apply" not in base_prohibitions
    ):
        base_prohibitions.append("no_apply")
    prohibitions = tuple(base_prohibitions)
    ordinals = tuple(extract_comparison_ordinals(clean))
    ack_req = is_ack_only_request(clean)
    done_sig = is_done_signal(clean)
    pending_tuple = tuple(p.strip() for p in pending_requests if p and p.strip())
    job_delta = extract_job_constraints(clean)
    amend = is_constraint_amendment(clean) and bool(active_job_constraints)
    time_budget = _extract_time_budget_minutes(clean)
    constraint_scope = "durable" if is_durable_preference_request(clean) else "task_local"

    # Active listening/ack-only mode suspends all action dispatch and tool selection.
    if ack_req or (ack_active and not done_sig):
        return TurnDecision(
            primary_intent="memory_input",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            prohibitions=tuple(sorted(set((*prohibitions, "ack_only", "no_write")))),
            ack_only_requested=ack_req,
            done_signal=False,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="ack_only_listening_mode",
        )

    # Carry pending questions across listening -> done transition so routing never classifies literal "done".
    if done_sig and pending_tuple:
        override = extract_done_override(clean)
        clean = override if override else "\n".join(pending_tuple)

    if hypothetical_schedule(clean):
        return TurnDecision(
            primary_intent="conversation",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            prohibitions=tuple(sorted(set((*prohibitions, "no_write")))),
            routing_reason="hypothetical_schedule",
        )
    # Stop/cancel background search without disturbing the active conversation/practice session.
    if is_stop_search_signal(clean) and not ack_active:
        return TurnDecision(
            primary_intent="task_control",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            prohibitions=prohibitions,
            done_signal=done_sig,
            carried_pending_requests=pending_tuple,
            is_stop_search=True,
            constraint_scope=constraint_scope,
            routing_reason="stop_search_only",
        )

    # Compare Nth and Mth from a prior result set without triggering new web discovery.
    if ordinals and re.search(r"\b(?:compare|difference|versus|vs\.?|between)\b", clean, re.I):
        return TurnDecision(
            primary_intent="recall",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            prohibitions=prohibitions,
            referenced_ordinals=ordinals,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="result_list_comparison",
        )

    # Constraint update on an active background job search (e.g. "Actually, remote roles only").
    if amend and job_delta.keys() & {"limit", "workMode", "location", "minSalaryInr", "stack"}:
        keep_others = not re.search(
            r"\b(?:reset|clear|drop)\s+(?:the\s+)?(?:other|all)\s+filters\b", clean, re.I
        )
        merged = merge_job_constraints(
            active_job_constraints, job_delta, keep_other_filters=keep_others
        )
        if time_budget and "timeBudgetMinutes" not in merged:
            merged["timeBudgetMinutes"] = time_budget
        if "no_apply" in prohibitions or (active_job_constraints or {}).get("noApply"):
            merged["noApply"] = True
        return TurnDecision(
            primary_intent="job_discovery",
            lead_prompt=clean,
            selected_agents=("browser",),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            constraints=merged,
            prohibitions=tuple(sorted(set((*prohibitions, "no_apply")))),
            is_constraint_update=True,
            keep_other_filters=keep_others,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="job_constraint_amendment",
        )

    # Explicit learning / tutoring prompts must stay conversational with zero unrelated tools.
    if (
        is_learning_or_tutoring_prompt(clean)
        and requested_agent == "auto"
        and not is_job_search_request(clean)
    ):
        return TurnDecision(
            primary_intent="tutoring",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            prohibitions=prohibitions,
            done_signal=done_sig,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="direct_tutoring_zero_tools",
        )

    # Pure job search request (must never fall into memory_input because of "salary").
    intent = classify_turn_intent(clean)
    if intent == "job_discovery" or is_job_search_request(clean):
        constraints = dict(job_delta)
        if time_budget:
            constraints["timeBudgetMinutes"] = time_budget
        # Preserve assist-only rule: never auto-apply from discovery requests.
        eff_prohibitions = tuple(sorted(set((*prohibitions, "no_apply"))))
        return TurnDecision(
            primary_intent="job_discovery",
            lead_prompt=clean,
            selected_agents=("browser", "strategy")
            if constraints.get("compareResume")
            else ("browser",),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            constraints=constraints,
            prohibitions=eff_prohibitions,
            done_signal=done_sig,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="job_discovery_assist_only",
        )

    from app.services.agent_registry import get_tool_names_for_agents, route_prompt_to_agents

    # Personal profile/memory recall questions resolve directly from authorized context without action tools.
    if (
        requested_agent == "auto"
        and is_profile_recall_question(clean)
        and not re.search(
            r"\b(?:tasks?|habits?|reminders?|projects?|goals?|budgets?|schedule|life\s*os)\b",
            clean,
            re.I,
        )
    ):
        return TurnDecision(
            primary_intent="recall",
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            constraints=job_delta,
            prohibitions=prohibitions,
            done_signal=done_sig,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason="direct_profile_recall_zero_tools",
        )

    if intent in _NO_TOOL_INTENTS and requested_agent == "auto":
        return TurnDecision(
            primary_intent=intent,
            lead_prompt=clean,
            selected_agents=(),
            selected_tools=(),
            language_code=lang_code,
            language_instruction=lang_instruction,
            constraints=job_delta,
            prohibitions=prohibitions,
            done_signal=done_sig,
            carried_pending_requests=pending_tuple,
            constraint_scope=constraint_scope,
            routing_reason=f"direct_{intent}_zero_tools",
        )

    agents = tuple(route_prompt_to_agents(clean, requested_agent))
    if not agents and requested_agent == "auto":
        agents = tuple(infer_mutation_agents(clean))
    # Suppress write/action tools whenever user explicitly forbids writes.
    tools = list(get_tool_names_for_agents(list(agents), max_tools=8)) if agents else []
    if not tools and agents:
        tools = list(mutation_write_tools(list(agents)))
    if "no_write" in prohibitions:
        tools = [
            t for t in tools if t not in ("propose_crud", "workspace_propose", "gmail_propose_send")
        ]
    if "no_apply" in prohibitions:
        tools = [t for t in tools if t != "browser_open_or_apply"]
    if "no_send_email" in prohibitions:
        tools = [t for t in tools if t != "gmail_propose_send"]

    return TurnDecision(
        primary_intent=intent,
        lead_prompt=clean,
        selected_agents=agents,
        selected_tools=tuple(tools),
        language_code=lang_code,
        language_instruction=lang_instruction,
        constraints=job_delta,
        prohibitions=prohibitions,
        referenced_ordinals=ordinals,
        done_signal=done_sig,
        carried_pending_requests=pending_tuple,
        constraint_scope=constraint_scope,
        routing_reason="specialist_route" if tools else "direct_conversation",
    )
