"""
File: run_service.py
Description: Execution service orchestrating the JARVIS 2.0 LangGraph turn loop.

Responsibilities:
    - Bind PolicyContext, ToolRegistry, ReceiptStore, LLM call adapter, and task delegator.
    - Execute independent read-only tool calls in bounded parallel batches (`asyncio.gather`).
    - Validate final text against run evidence (`validate_response_claims`) and enforce
      `WritePolicy` before any memory/skill/artifact hook.
    - Measure structured phase latencies (`context_ms`, `model_ms`, `tool_ms`).

Dependencies:
    - langgraph
    - app.services.agent_runtime.{broker,context,contracts,evidence,graph,policy}

Used by:
    - orchestrator.py (when `JARVIS_AGENT_RUNTIME=v2`)
    - app.browser.worker (`run_specialist_graph_job`)
    - tests/agent_v2/test_graph.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from app.core.config import get_settings
from app.services.agent_runtime.broker import (
    BrokerContext,
    ReceiptStore,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.context import assemble_v2_context
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    RunState,
    TaskSpec,
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    TurnRequest,
    WritePolicy,
)
from app.services.agent_runtime.evidence import validate_response_claims
from app.services.agent_runtime.graph import (
    AgentGraphNodes,
    AgentState,
    build_personal_agent_graph,
    scoped_thread_id,
)
from app.services.agent_runtime.policy import (
    PolicyContext,
    resolve_effective_policy,
    side_effect_allowed,
)

ModelCallable = Callable[[AgentState], Awaitable[dict[str, Any]]]
DelegateCallable = Callable[[TaskSpec, PolicyContext], Awaitable[dict[str, Any]]]


@dataclass(slots=True)
class RuntimeResult:
    """Normalized outcome returned by a single v2 LangGraph turn or specialist run."""

    run_id: str
    state: RunState
    reply: str
    warnings: list[str] = field(default_factory=list)
    tool_results: list[dict[str, Any]] = field(default_factory=list)
    delegated_tasks: list[dict[str, Any]] = field(default_factory=list)
    evidence_ids: list[str] = field(default_factory=list)
    pending_question: dict[str, Any] | None = None
    phase_timings_ms: dict[str, float] = field(default_factory=dict)
    allowed_side_effects: dict[str, bool] = field(default_factory=dict)
    error_code: str | None = None


async def run_agent_turn(
    *,
    run_id: str,
    tenant_id: str,
    owner_id: str,
    request: TurnRequest,
    registry: ToolRegistry,
    receipts: ReceiptStore,
    model_fn: ModelCallable,
    delegate_fn: DelegateCallable | None = None,
    server_default_policy: WritePolicy | None = None,
    profile_summary: str = "",
    facts: list[dict[str, Any]] | None = None,
    thread: list[dict[str, str]] | None = None,
    active_tasks: list[dict[str, Any]] | None = None,
    timezone_name: str = "Asia/Kolkata",
    checkpointer: Any | None = None,
    max_steps: int | None = None,
    max_tool_calls: int | None = None,
    check_cancel: Callable[[], Awaitable[None]] | None = None,
    db: Any = None,
    redis: Any = None,
) -> RuntimeResult:
    """Execute one JARVIS 2.0 LangGraph turn with injected dependencies."""
    cfg = get_settings()
    eff_max_steps = int(max_steps if max_steps is not None else cfg.jarvis_agent_max_steps)
    eff_max_tools = int(
        max_tool_calls if max_tool_calls is not None else cfg.jarvis_agent_max_tool_calls
    )
    policy = resolve_effective_policy(
        server_default=server_default_policy or WritePolicy(),
        user_text=request.text,
        temporary=request.temporary,
        client_preferences=request.preferences,
    )
    policy_ctx = PolicyContext(
        tenant_id=tenant_id,
        owner_id=owner_id,
        effective_policy=policy,
        temporary=request.temporary,
    )
    timings: dict[str, float] = {"context_ms": 0.0, "model_ms": 0.0, "tool_ms": 0.0}

    async def context_node(state: AgentState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        started = time.monotonic()
        ctx = assemble_v2_context(
            timezone_name=timezone_name,
            profile_summary=profile_summary,
            facts=facts,
            thread=thread,
            active_tasks=active_tasks,
            available_tools=registry.list_manifest(),
            policy=policy,
        )
        timings["context_ms"] += (time.monotonic() - started) * 1000.0
        return {
            "context": ctx,
            "allowed_tools": registry.list_names(),
            "step_count": 0,
            "tool_call_count": 0,
            "results": [],
            "evidence_by_id": {},
            "executed_providers": [],
            "delegated_tasks": [],
        }

    async def model_node(state: AgentState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        started = time.monotonic()
        if state.get("error_code") == "BUDGET_EXCEEDED":
            return {"outcome": "final"}
        decision = await model_fn(state)
        if (
            decision.get("outcome") in {"tool", "delegate"}
            and state["step_count"] + 1 >= eff_max_steps
        ):
            return {
                "outcome": "final",
                "status": "partial",
                "error_code": "BUDGET_EXCEEDED",
                "final_text": "I reached the step limit before finishing.",
            }
        timings["model_ms"] += (time.monotonic() - started) * 1000.0
        return {
            **decision,
            "step_count": int(state.get("step_count") or 0) + 1,
        }

    async def tools_node(state: AgentState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        started = time.monotonic()
        pending = list(state.get("pending_calls") or [])
        used = int(state.get("tool_call_count") or 0)
        remaining_budget = max(0, eff_max_tools - used)
        batch = pending[:remaining_budget]
        if not batch:
            return {
                "pending_calls": [],
                "outcome": "final",
                "status": RunState.PARTIAL.value,
                "error_code": "BUDGET_EXCEEDED",
            }

        broker_ctx = BrokerContext(
            policy_ctx=policy_ctx,
            run_id=run_id,
            conversation_id=request.conversation_id,
            db=db,
            redis=redis,
        )

        # Only run independent read-only calls concurrently.
        read_invocations: list[ToolInvocation] = []
        seq_invocations: list[ToolInvocation] = []
        validation_errors: list[ToolResult] = []
        for idx, raw_call in enumerate(batch):
            try:
                inv = ToolInvocation.model_validate(raw_call)
            except ValidationError as exc:
                raw_name = (
                    str(raw_call.get("name") or "unknown")
                    if isinstance(raw_call, dict)
                    else "unknown"
                )
                raw_id = (
                    str(raw_call.get("call_id") or f"invalid-{idx}")
                    if isinstance(raw_call, dict)
                    else f"invalid-{idx}"
                )
                validation_errors.append(
                    ToolResult(
                        call_id=raw_id,
                        tool=raw_name,
                        status="error",
                        error_code=ToolErrorCode.INVALID_ARGUMENT,
                        user_message=f"Malformed tool call ({exc.error_count()} error(s)).",
                    )
                )
                continue
            tdef = registry.get(inv.name)
            if tdef is not None and tdef.risk == "read":
                read_invocations.append(inv)
            else:
                seq_invocations.append(inv)

        executed: list[ToolResult] = list(validation_errors)
        if read_invocations and db is not None:
            # A SQLAlchemy AsyncSession cannot run concurrent statements.
            seq_invocations = read_invocations + seq_invocations
        elif read_invocations:
            executed.extend(
                await asyncio.gather(
                    *(invoke_tool(broker_ctx, inv, registry, receipts) for inv in read_invocations)
                )
            )
        for inv in seq_invocations:
            if check_cancel is not None:
                await check_cancel()
            executed.append(await invoke_tool(broker_ctx, inv, registry, receipts))

        new_results = list(state.get("results") or [])
        ev_map = dict(state.get("evidence_by_id") or {})
        providers = set(state.get("executed_providers") or [])
        for res in executed:
            new_results.append(res.model_dump(mode="json"))
            if res.provider and res.status in {"ok", "empty"}:
                providers.add(res.provider)
            for ev in res.evidence:
                ev_map[ev.evidence_id] = ev.model_dump(mode="json")
                if ev.provider and res.status in {"ok", "empty"}:
                    providers.add(ev.provider)

        timings["tool_ms"] += (time.monotonic() - started) * 1000.0
        warnings = list(state.get("warnings") or [])
        if len(pending) > len(batch):
            warnings.append("TOOL_CALL_BUDGET_TRUNCATED")
        return {
            "pending_calls": [],
            "results": new_results,
            "evidence_by_id": ev_map,
            "executed_providers": sorted(providers),
            "tool_call_count": used + len(batch),
            "warnings": warnings,
        }

    async def delegate_node(state: AgentState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        if not side_effect_allowed(policy, "background") or delegate_fn is None:
            return {
                "pending_delegations": [],
                "warnings": [*list(state.get("warnings") or []), "BACKGROUND_DELEGATION_BLOCKED"],
            }
        delegated = list(state.get("delegated_tasks") or [])
        for raw_spec in state.get("pending_delegations") or []:
            spec = TaskSpec.model_validate(raw_spec)
            handle = await delegate_fn(spec, policy_ctx)
            delegated.append(handle)
        return {"pending_delegations": [], "delegated_tasks": delegated}

    async def await_input_node(state: AgentState) -> dict[str, Any]:
        return {"status": RunState.WAITING_INPUT.value}

    async def finalize_node(state: AgentState) -> dict[str, Any]:
        if check_cancel is not None:
            await check_cancel()
        ev_refs = {
            k: EvidenceRef.model_validate(v) for k, v in (state.get("evidence_by_id") or {}).items()
        }
        has_send_receipt = any(
            r.get("tool") in {"gmail_send", "send_email"} and r.get("status") == "ok"
            for r in (state.get("results") or [])
        )
        safe_reply, warnings = validate_response_claims(
            str(state.get("final_text") or ""),
            evidence_by_id=ev_refs,
            executed_providers=set(state.get("executed_providers") or []),
            has_send_receipt=has_send_receipt,
        )
        raw_status = str(state.get("status") or RunState.SUCCEEDED.value)
        if state.get("outcome") == "failed":
            raw_status = RunState.FAILED.value
        elif state.get("pending_question") and state.get("outcome") == "ask":
            raw_status = RunState.WAITING_INPUT.value
        return {
            "final_text": safe_reply,
            "warnings": [*list(state.get("warnings") or []), *warnings],
            "status": raw_status,
        }

    nodes = AgentGraphNodes(
        context=context_node,
        model=model_node,
        tools=tools_node,
        delegate=delegate_node,
        await_input=await_input_node,
        finalize=finalize_node,
    )
    compiled = build_personal_agent_graph(nodes, checkpointer=checkpointer)
    initial_state: AgentState = {
        "run_id": run_id,
        "conversation_id": request.conversation_id,
        "owner_id": owner_id,
        "tenant_id": tenant_id,
        "user_text": request.text,
        "temporary": request.temporary,
        "policy": policy.model_dump(mode="json"),
        "max_steps": eff_max_steps,
        "max_tool_calls": eff_max_tools,
    }
    config = {
        "recursion_limit": 2 * eff_max_steps + 6,
        "configurable": {"thread_id": scoped_thread_id(tenant_id, owner_id, run_id)},
    }
    final_state = await compiled.ainvoke(initial_state, config=config)

    final_run_state = RunState(final_state.get("status", RunState.SUCCEEDED.value))
    return RuntimeResult(
        run_id=run_id,
        state=final_run_state,
        reply=str(final_state.get("final_text") or ""),
        warnings=list(final_state.get("warnings") or []),
        tool_results=list(final_state.get("results") or []),
        delegated_tasks=list(final_state.get("delegated_tasks") or []),
        evidence_ids=sorted((final_state.get("evidence_by_id") or {}).keys()),
        pending_question=final_state.get("pending_question"),
        phase_timings_ms={k: round(v, 2) for k, v in timings.items()},
        allowed_side_effects={
            sink: side_effect_allowed(policy, sink)
            for sink in ("memory", "skill_suggestion", "artifact", "background")
        },
        error_code=final_state.get("error_code"),
    )
