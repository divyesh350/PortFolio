"""
File: react_subgraph.py
Description: Single reusable LangGraph ReAct subgraph for both standalone lead turns
             and dynamically instantiated specialist workers (AF-03, AF-11).

Responsibilities:
    - Execute `prepare_step -> decide -> (execute_tools | discover_more_tools |
      pause_for_input | package_result)` using native LangGraph 1.3.6 `StateGraph`.
    - Run independent read-only tool calls concurrently ONLY when no single shared
      SQLAlchemy `AsyncSession` is passed (writes remain strictly sequential).
    - Strip write/proposal tools after any untrusted read observation inside the loop
      so external/web data can never directly trigger mutations.
    - Detect repeated non-advancing `(tool, args, observation_digest)` loops and stop
      cleanly with `status='partial'` instead of spinning.
    - Enforce step, tool-call, and cancellation budgets across every iteration.

Dependencies:
    - langgraph
    - pydantic
    - app.services.agent_runtime.{broker,catalog.discovery,contracts,evidence,policy}

Used by:
    - agent_runtime/{native_turn,specialist,planning/executor,orchestrator_v2}.py
    - tests/agent_v2/test_phase3_react_and_life_os.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from app.services.agent_runtime.broker import (
    BrokerContext,
    ReceiptStore,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.catalog.discovery import discover_tools
from app.services.agent_runtime.context_manager import ContextGrant, assemble_role_context
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
)
from app.services.agent_runtime.evidence import validate_response_claims
from app.services.agent_runtime.graph import scoped_thread_id
from app.services.agent_runtime.policy import PolicyContext


class ReactState(TypedDict, total=False):
    """Serializable LangGraph state for one reusable ReAct execution."""

    run_id: str
    task_id: str | None
    conversation_id: str
    tenant_id: str
    owner_id: str
    objective: str
    instructions: str
    constraints: list[str]
    success_criteria: list[str]
    policy: dict[str, Any]
    step_count: int
    tool_call_count: int
    max_steps: int
    max_tool_calls: int
    has_untrusted_read: bool
    discovery_query: str | None
    tool_summaries: list[dict[str, Any]]
    tool_schemas: list[dict[str, Any]]
    pending_calls: list[dict[str, Any]]
    results: list[dict[str, Any]]
    evidence_by_id: dict[str, dict[str, Any]]
    executed_providers: list[str]
    seen_action_hashes: list[str]
    repeat_count: int
    pending_question: dict[str, Any] | None
    outcome: Literal["tool", "discover", "ask", "final", "failed", "partial"]
    status: Literal["complete", "partial", "failed", "blocked", "waiting_input"]
    final_text: str
    warnings: list[str]
    error_code: str | None
    context_manifest: dict[str, Any]
    context_packet: dict[str, Any] | None


ReactDecideFn = Callable[[ReactState], Awaitable[dict[str, Any]]]


@dataclass(slots=True)
class ReactSubgraphResult:
    """Normalized typed outcome returned by `run_react_subgraph`."""

    status: Literal["complete", "partial", "failed", "blocked", "waiting_input"]
    reply: str
    results: list[dict[str, Any]] = field(default_factory=list)
    evidence_by_id: dict[str, dict[str, Any]] = field(default_factory=dict)
    executed_providers: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    pending_question: dict[str, Any] | None = None
    error_code: str | None = None
    steps_used: int = 0
    tool_calls_used: int = 0
    non_progress_stopped: bool = False
    context_manifest: dict[str, Any] = field(default_factory=dict)


def _action_digest(name: str, args: dict[str, Any], result_data: dict[str, Any]) -> str:
    payload = json.dumps(
        {"tool": name, "args": args, "obs": result_data},
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _choose_after_decide(state: ReactState) -> str:
    outcome = state.get("outcome", "final")
    steps = int(state.get("step_count") or 0)
    max_steps = int(state.get("max_steps") or 8)
    if steps >= max_steps and outcome in {"tool", "discover"}:
        return "package_result"
    return {
        "tool": "execute_tools",
        "discover": "discover_more_tools",
        "ask": "pause_for_input",
        "final": "package_result",
        "partial": "package_result",
        "failed": "package_result",
    }.get(outcome, "package_result")


def _choose_after_observe(state: ReactState) -> str:
    if state.get("outcome") in {"partial", "failed", "final"}:
        return "package_result"
    if int(state.get("step_count") or 0) >= int(state.get("max_steps") or 8):
        return "package_result"
    return "prepare_step"


def build_react_subgraph(
    *,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    policy_ctx: PolicyContext,
    grant: ContextGrant,
    decide_fn: ReactDecideFn,
    allowed_capabilities: frozenset[str] | None = None,
    connected_connectors: frozenset[str] | None = None,
    free_only: bool = True,
    max_repeats: int = 2,
    check_cancel: Callable[[], Awaitable[None]] | None = None,
    db: Any = None,
    redis: Any = None,
    checkpointer: Any | None = None,
    model_window: int = 32_768,
    on_checkpoint: Callable[[ReactState], Awaitable[None]] | None = None,
) -> Any:
    """Compile the single reusable LangGraph ReAct subgraph."""

    async def prepare_step(state: ReactState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        query = state.get("discovery_query")
        if query is None:
            query = state.get("objective") or ""
        disc = discover_tools(
            registry,
            query=query,
            policy_ctx=policy_ctx,
            connected_connectors=connected_connectors,
            allowed_capabilities=allowed_capabilities,
            free_only=free_only,
        )
        # Never expose write/proposal tools after untrusted read observations in this loop.
        summaries = disc.summaries
        schemas = disc.hydrated_schemas
        if state.get("has_untrusted_read"):
            summaries = [s for s in summaries if s.get("risk") == "read"]
            schemas = [s for s in schemas if s.get("risk") == "read"]

        ev_list = list((state.get("evidence_by_id") or {}).values())
        packet = assemble_role_context(
            grant=grant,
            instructions=state.get("instructions") or "",
            objective=state.get("objective") or "",
            policy=policy_ctx.effective_policy,
            constraints=state.get("constraints"),
            success_criteria=state.get("success_criteria"),
            tool_manifest=schemas,
            model_window=model_window,
            evidence=ev_list,
        )
        return {
            "tool_summaries": summaries,
            "tool_schemas": schemas,
            "context_manifest": packet.manifest.model_dump(mode="json") if packet.manifest else {},
            "context_packet": packet.to_prompt_dict(),
        }

    async def decide(state: ReactState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        decision = await decide_fn(state)
        next_step = int(state.get("step_count") or 0) + 1
        outcome = str(decision.get("outcome") or "final")
        if next_step >= int(state.get("max_steps") or 8) and outcome in {"tool", "discover"}:
            return {
                "step_count": next_step,
                "outcome": "partial",
                "status": "partial",
                "error_code": "BUDGET_EXCEEDED",
                "final_text": str(
                    decision.get("final_text")
                    or state.get("final_text")
                    or "Reached the step budget with partial observations."
                ),
            }
        return {**decision, "step_count": next_step}

    async def discover_more_tools(state: ReactState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        return {
            "discovery_query": str(state.get("discovery_query") or state.get("objective") or "")
        }

    async def execute_tools(state: ReactState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        pending = list(state.get("pending_calls") or [])
        used = int(state.get("tool_call_count") or 0)
        budget_left = max(0, int(state.get("max_tool_calls") or 16) - used)
        batch = pending[:budget_left]
        if not batch:
            return {
                "pending_calls": [],
                "outcome": "partial",
                "status": "partial",
                "error_code": "BUDGET_EXCEEDED",
                "final_text": "Reached the tool-call budget before completing all steps.",
            }

        has_read = bool(state.get("has_untrusted_read"))
        read_invs: list[ToolInvocation] = []
        seq_invs: list[ToolInvocation] = []
        inv_args_by_id: dict[str, dict[str, Any]] = {}
        outcomes: list[ToolResult] = []
        warnings = list(state.get("warnings") or [])

        for idx, raw in enumerate(batch):
            try:
                inv = ToolInvocation.model_validate(raw)
            except ValidationError as exc:
                outcomes.append(
                    ToolResult(
                        call_id=f"invalid-{idx}",
                        tool=str(raw.get("name") if isinstance(raw, dict) else "unknown"),
                        status="error",
                        error_code=ToolErrorCode.INVALID_ARGUMENT,
                        user_message=f"Malformed tool call ({exc.error_count()} error(s)).",
                    )
                )
                continue
            inv_args_by_id[inv.call_id] = dict(inv.arguments)
            tdef = registry.get(inv.name)
            # Enforce read-then-propose boundary against untrusted read outputs.
            if has_read and tdef is not None and tdef.risk != "read":
                warnings.append("WRITE_BLOCKED_AFTER_UNTRUSTED_READ")
                outcomes.append(
                    ToolResult(
                        call_id=inv.call_id,
                        tool=inv.name,
                        status="blocked",
                        error_code=ToolErrorCode.POLICY_DENIED,
                        user_message=(
                            "Write/proposal tools cannot be triggered from untrusted read outputs "
                            "inside the same execution loop."
                        ),
                    )
                )
                continue
            if tdef is not None and tdef.risk == "read":
                read_invs.append(inv)
            else:
                seq_invs.append(inv)

        async def _dispatch(inv: ToolInvocation) -> ToolResult:
            tdef = registry.get(inv.name)
            bctx = BrokerContext(
                policy_ctx=policy_ctx,
                run_id=state["run_id"],
                task_id=state.get("task_id"),
                conversation_id=state["conversation_id"],
                operation_key=f"{state['run_id']}:{inv.call_id}",
                free_only=free_only,
                expected_schema_digest=tdef.computed_schema_digest() if tdef else None,
                catalog_generation=tdef.generation if tdef else None,
                db=db,
                redis=redis,
            )
            return await invoke_tool(bctx, inv, registry, receipts)

        # SQLAlchemy AsyncSession cannot run concurrent statements; serialize when db is shared.
        if read_invs and db is not None:
            seq_invs = read_invs + seq_invs
        elif read_invs:
            outcomes.extend(await asyncio.gather(*(_dispatch(inv) for inv in read_invs)))

        for inv in seq_invs:
            if check_cancel is not None:
                await check_cancel()
            outcomes.append(await _dispatch(inv))

        new_results = list(state.get("results") or [])
        ev_map = dict(state.get("evidence_by_id") or {})
        providers = set(state.get("executed_providers") or [])
        seen = list(state.get("seen_action_hashes") or [])
        repeat_count = int(state.get("repeat_count") or 0)
        saw_read_now = has_read

        for res in outcomes:
            tdef = registry.get(res.tool)
            if tdef is not None and tdef.risk == "read" and res.status in {"ok", "partial"}:
                saw_read_now = True
            new_results.append(res.model_dump(mode="json"))
            if res.provider and res.status in {"ok", "empty"}:
                providers.add(res.provider)
            for ev in res.evidence:
                ev_map[ev.evidence_id] = ev.model_dump(mode="json")
                if ev.provider and res.status in {"ok", "empty"}:
                    providers.add(ev.provider)
            digest = _action_digest(res.tool, inv_args_by_id.get(res.call_id, {}), res.data)
            if digest in seen:
                repeat_count += 1
            else:
                seen.append(digest)

        if len(pending) > len(batch):
            warnings.append("TOOL_CALL_BUDGET_TRUNCATED")

        return {
            "pending_calls": [],
            "results": new_results,
            "evidence_by_id": ev_map,
            "executed_providers": sorted(providers),
            "tool_call_count": used + len(batch),
            "has_untrusted_read": saw_read_now,
            "seen_action_hashes": seen,
            "repeat_count": repeat_count,
            "warnings": warnings,
        }

    async def observe_and_guard(state: ReactState) -> dict[str, Any]:
        if on_checkpoint is not None:
            await on_checkpoint(state)
        if int(state.get("repeat_count") or 0) >= max_repeats:
            return {
                "outcome": "partial",
                "status": "partial",
                "error_code": "NO_PROGRESS_STOP",
                "warnings": [*list(state.get("warnings") or []), "NO_PROGRESS_STOP"],
                "final_text": str(
                    state.get("final_text")
                    or "Stopped after repeated identical observations with no new progress."
                ),
            }
        return {}

    async def pause_for_input(state: ReactState) -> dict[str, Any]:
        return {"status": "waiting_input", "pending_calls": []}

    async def package_result(state: ReactState) -> dict[str, Any]:
        ev_refs = {
            k: EvidenceRef.model_validate(v) for k, v in (state.get("evidence_by_id") or {}).items()
        }
        has_send_receipt = any(
            r.get("tool") in {"gmail_send", "send_email", "comms_email_send"}
            and r.get("status") == "ok"
            for r in (state.get("results") or [])
        )
        safe_reply, claim_warnings = validate_response_claims(
            str(state.get("final_text") or ""),
            evidence_by_id=ev_refs,
            executed_providers=set(state.get("executed_providers") or []),
            has_send_receipt=has_send_receipt,
        )
        outcome = state.get("outcome", "final")
        final_status: Literal["complete", "partial", "failed", "blocked", "waiting_input"] = (
            "waiting_input"
            if outcome == "ask" or state.get("status") == "waiting_input"
            else "failed"
            if outcome == "failed"
            else "partial"
            if outcome == "partial" or state.get("status") == "partial"
            else "complete"
        )
        return {
            "final_text": safe_reply,
            "status": final_status,
            "warnings": [*list(state.get("warnings") or []), *claim_warnings],
        }

    graph = StateGraph(ReactState)
    graph.add_node("prepare_step", prepare_step)
    graph.add_node("decide", decide)
    graph.add_node("discover_more_tools", discover_more_tools)
    graph.add_node("execute_tools", execute_tools)
    graph.add_node("observe_and_guard", observe_and_guard)
    graph.add_node("pause_for_input", pause_for_input)
    graph.add_node("package_result", package_result)

    graph.add_edge(START, "prepare_step")
    graph.add_edge("prepare_step", "decide")
    graph.add_conditional_edges(
        "decide",
        _choose_after_decide,
        {
            "execute_tools": "execute_tools",
            "discover_more_tools": "discover_more_tools",
            "pause_for_input": "pause_for_input",
            "package_result": "package_result",
        },
    )
    graph.add_edge("discover_more_tools", "prepare_step")
    graph.add_edge("execute_tools", "observe_and_guard")
    graph.add_conditional_edges(
        "observe_and_guard",
        _choose_after_observe,
        {
            "prepare_step": "prepare_step",
            "package_result": "package_result",
        },
    )
    graph.add_edge("pause_for_input", "package_result")
    graph.add_edge("package_result", END)
    return graph.compile(checkpointer=checkpointer)


async def run_react_subgraph(
    *,
    run_id: str,
    conversation_id: str,
    tenant_id: str,
    owner_id: str,
    objective: str,
    instructions: str,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    policy_ctx: PolicyContext,
    grant: ContextGrant,
    decide_fn: ReactDecideFn,
    task_id: str | None = None,
    constraints: list[str] | None = None,
    success_criteria: list[str] | None = None,
    initial_evidence: dict[str, dict[str, Any]] | None = None,
    initial_results: list[dict[str, Any]] | None = None,
    allowed_capabilities: frozenset[str] | None = None,
    connected_connectors: frozenset[str] | None = None,
    free_only: bool = True,
    max_steps: int = 8,
    max_tool_calls: int = 16,
    max_repeats: int = 2,
    check_cancel: Callable[[], Awaitable[None]] | None = None,
    db: Any = None,
    redis: Any = None,
    checkpointer: Any | None = None,
    model_window: int = 32_768,
    on_checkpoint: Callable[[ReactState], Awaitable[None]] | None = None,
) -> ReactSubgraphResult:
    """Execute one bounded ReAct subgraph for either standalone lead or specialist task."""
    compiled = build_react_subgraph(
        registry=registry,
        receipts=receipts,
        policy_ctx=policy_ctx,
        grant=grant,
        decide_fn=decide_fn,
        allowed_capabilities=allowed_capabilities,
        connected_connectors=connected_connectors,
        free_only=free_only,
        max_repeats=max_repeats,
        check_cancel=check_cancel,
        db=db,
        redis=redis,
        checkpointer=checkpointer,
        model_window=model_window,
        on_checkpoint=on_checkpoint,
    )
    thread_key = f"{run_id}:{task_id}" if task_id else run_id
    initial_state: ReactState = {
        "run_id": run_id,
        "task_id": task_id,
        "conversation_id": conversation_id,
        "tenant_id": tenant_id,
        "owner_id": owner_id,
        "objective": objective,
        "instructions": instructions,
        "constraints": list(constraints or []),
        "success_criteria": list(success_criteria or []),
        "policy": policy_ctx.effective_policy.model_dump(mode="json"),
        "step_count": 0,
        "tool_call_count": 0,
        "max_steps": max(1, int(max_steps)),
        "max_tool_calls": max(0, int(max_tool_calls)),
        "has_untrusted_read": False,
        "results": list(initial_results or []),
        "evidence_by_id": dict(initial_evidence or {}),
        "executed_providers": [],
        "seen_action_hashes": [],
        "repeat_count": 0,
        "warnings": [],
    }
    state = await compiled.ainvoke(
        initial_state,
        config={
            "recursion_limit": 3 * max(2, int(max_steps)) + 8,
            "configurable": {"thread_id": scoped_thread_id(tenant_id, owner_id, thread_key)},
        },
    )
    return ReactSubgraphResult(
        status=state.get("status", "complete"),
        reply=str(state.get("final_text") or ""),
        results=list(state.get("results") or []),
        evidence_by_id=dict(state.get("evidence_by_id") or {}),
        executed_providers=list(state.get("executed_providers") or []),
        warnings=list(state.get("warnings") or []),
        pending_question=state.get("pending_question"),
        error_code=state.get("error_code"),
        steps_used=int(state.get("step_count") or 0),
        tool_calls_used=int(state.get("tool_call_count") or 0),
        non_progress_stopped=state.get("error_code") == "NO_PROGRESS_STOP",
        context_manifest=dict(state.get("context_manifest") or {}),
    )
