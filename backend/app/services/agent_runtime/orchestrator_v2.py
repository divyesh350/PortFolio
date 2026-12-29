"""
File: orchestrator_v2.py
Description: Lead-first V2 turn entry preparation running BEFORE legacy keyword routing (AF-02).

Responsibilities:
    - Produce `InterpretationRecord` (lead-integrated by default; optional fast repair only
      for degraded STT / high ambiguity) while preserving immutable `original_text`.
    - Run pre-authorized canonical capability discovery (`discover_tools`) before any legacy
      `route_prompt_to_agents` / `classify_regions` dispatch.
    - Keep `orchestrator.py` changes minimal and instantly reversible via feature flags.

Dependencies:
    - app.services.agent_runtime.{catalog,interpretation,policy}

Used by:
    - orchestrator.py (when `agent_v2_enabled()` and `dynamic_catalog_mode() == 'on'`)
    - tests/agent_v2/test_phase3_react_and_life_os.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from app.services.agent_runtime.broker import ReceiptStore, ToolRegistry
from app.services.agent_runtime.catalog.discovery import DiscoveryResult, discover_tools
from app.services.agent_runtime.compactor import (
    bounded_sync_fallback_messages,
    enqueue_compaction_if_needed,
    load_active_summary,
)
from app.services.agent_runtime.context_manager import (
    assemble_role_context,
    default_grant_for_role,
)
from app.services.agent_runtime.contracts import WritePolicy
from app.services.agent_runtime.interpretation import (
    InterpretationRecord,
    maybe_repair_degraded_input,
)
from app.services.agent_runtime.policy import PolicyContext, resolve_effective_policy
from app.services.agent_runtime.react_subgraph import (
    ReactState,
    ReactSubgraphResult,
    run_react_subgraph,
)


@dataclass(slots=True)
class PreparedLeadTurn:
    """Typed entry envelope produced by the AI-first lead preamble."""

    interpretation: InterpretationRecord
    policy_ctx: PolicyContext
    discovery: DiscoveryResult
    selected_strategy: Literal[
        "direct", "clarify", "react", "plan", "parallel_plan", "delegate"
    ] = "direct"
    warnings: list[str] = field(default_factory=list)


async def prepare_lead_turn(
    *,
    tenant_id: str,
    owner_id: str,
    raw_text: str,
    registry: ToolRegistry,
    channel: Literal["chat", "voice", "today"] = "chat",
    temporary: bool = False,
    free_only: bool = True,
    connected_connectors: frozenset[str] | None = None,
    stt_confidence: float | None = None,
    timezone_name: str = "Asia/Kolkata",
    language: str = "auto",
    repair_generate: Any | None = None,
) -> PreparedLeadTurn:
    """Build deterministic policy floor, interpretation, and scoped tool shortlist."""
    policy = resolve_effective_policy(
        server_default=WritePolicy(),
        user_text=raw_text,
        temporary=temporary,
    )
    policy_ctx = PolicyContext(
        tenant_id=tenant_id,
        owner_id=owner_id,
        effective_policy=policy,
        temporary=temporary,
    )
    interp = await maybe_repair_degraded_input(
        raw_text,
        channel=channel,
        stt_confidence=stt_confidence,
        timezone_name=timezone_name,
        language=language,
        generate=repair_generate,
    )
    disc = discover_tools(
        registry,
        query=interp.normalized_intent,
        policy_ctx=policy_ctx,
        connected_connectors=connected_connectors,
        free_only=free_only,
    )
    strategy = _select_lead_strategy(interp, disc)
    return PreparedLeadTurn(
        interpretation=interp,
        policy_ctx=policy_ctx,
        discovery=disc,
        selected_strategy=strategy,
    )


def _select_lead_strategy(
    interp: InterpretationRecord, disc: DiscoveryResult
) -> Literal["direct", "clarify", "react", "plan", "parallel_plan", "delegate"]:
    """Choose the minimal sufficient bounded strategy for the lead turn.

    Deterministic guards narrow the choice but never hard-code an agent by keyword.
    Simple greetings/tutoring select "direct" with zero tool calls.
    """
    # Explicit ambiguity or a request for clarification always short-circuits to clarify.
    if interp.needs_clarification or interp.clarification is not None:
        return "clarify"
    # No applicable tools -> pure direct reply, no mandatory preflight hops.
    if not disc.matched_names:
        return "direct"
    text = (interp.original_text or "").lower()
    # Delegation signals: background/delegated multi-step work the lead should not execute inline.
    delegation_hints = (
        "delegate",
        "background",
        "schedule",
        "run in the background",
        "as a task",
    )
    if any(hint in text for hint in delegation_hints) and len(disc.matched_names) > 1:
        return "delegate"
    # Multiple matched capabilities -> plan; independent hints -> parallel_plan.
    if len(disc.matched_names) > 1:
        independent_hints = ("and ", "also ", "then ", "after that", "both ")
        if any(hint in text for hint in independent_hints):
            return "parallel_plan"
        return "plan"
    # Single applicable capability -> bounded ReAct step.
    return "react"


async def run_lead_turn_v2(
    *,
    run_id: str,
    conversation_id: str,
    tenant_id: str,
    owner_id: str,
    raw_text: str,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    decide_fn: Any,
    messages: list[dict[str, Any]] | None = None,
    channel: Literal["chat", "voice", "today"] = "chat",
    temporary: bool = False,
    free_only: bool = True,
    model_window: int = 32_768,
    connected_connectors: frozenset[str] | None = None,
    check_cancel: Any | None = None,
    db: Any = None,
    redis: Any = None,
    checkpointer: Any | None = None,
) -> tuple[PreparedLeadTurn, ReactSubgraphResult]:
    """Execute one live V2 lead turn through ContextManager, async compaction, and ReAct subgraph."""
    from app.core.utils import AccountScope

    prepared = await prepare_lead_turn(
        tenant_id=tenant_id,
        owner_id=owner_id,
        raw_text=raw_text,
        registry=registry,
        channel=channel,
        temporary=temporary,
        free_only=free_only,
        connected_connectors=connected_connectors,
    )
    scope = AccountScope(tenant_id=tenant_id, owner_id=owner_id)
    summary = (
        await load_active_summary(db, scope=scope, session_id=conversation_id)
        if db is not None and not temporary
        else None
    )
    hist = list(messages or [])
    # Preserve immutable original_text, interpreted intent, language, explicit
    # negations (prohibitions), and constraints in the mandatory context so the
    # model never drops policy-relevant signals during budgeting/compaction.
    interp = prepared.interpretation
    extra_constraints: list[str] = list(interp.prohibitions)
    if interp.language and interp.language != "auto":
        extra_constraints.append(f"language={interp.language}")
    if (
        interp.normalized_intent
        and interp.normalized_intent.strip() != interp.original_text.strip()
    ):
        extra_constraints.append(f"interpreted_intent={interp.normalized_intent.strip()}")
    grant = default_grant_for_role("react_step", purpose="lead_turn")
    packet = assemble_role_context(
        grant=grant,
        instructions="Lead V2",
        objective=prepared.interpretation.original_text,
        policy=prepared.policy_ctx.effective_policy,
        constraints=extra_constraints,
        summary=summary,
        history=hist,
        model_window=model_window,
    )
    budget = packet.manifest.input_budget if packet.manifest else 3_000
    if hist and not temporary:
        await enqueue_compaction_if_needed(
            redis,
            scope=scope,
            session_id=conversation_id,
            messages=hist,
            input_budget_tokens=budget,
            temporary=temporary,
            latest_message_id=str(hist[-1].get("id") or ""),
        )
        if packet.manifest and packet.manifest.over_budget:
            _, preserved = bounded_sync_fallback_messages(hist, input_budget_tokens=budget)
            extra_constraints = list(dict.fromkeys([*extra_constraints, *preserved]))

    async def _wrapped_decide(state: ReactState) -> dict[str, Any]:
        return await decide_fn(state)

    result = await run_react_subgraph(
        run_id=run_id,
        conversation_id=conversation_id,
        tenant_id=tenant_id,
        owner_id=owner_id,
        objective=prepared.interpretation.original_text,
        instructions="Lead V2",
        constraints=extra_constraints,
        registry=registry,
        receipts=receipts,
        policy_ctx=prepared.policy_ctx,
        grant=grant,
        decide_fn=_wrapped_decide,
        connected_connectors=connected_connectors,
        free_only=free_only,
        check_cancel=check_cancel,
        db=db,
        redis=redis,
        checkpointer=checkpointer,
        model_window=model_window,
    )
    return prepared, result
