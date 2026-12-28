"""
File: graph.py
Description: LangGraph StateGraph assembly for the JARVIS 2.0 agent-first loop (PRD §4.2).

Responsibilities:
    - Assemble `context -> model -> (tools | delegate | await_input | finalize)` StateGraph.
    - Guarantee strictly scoped checkpoint thread IDs `t:{tenant_id}:u:{owner_id}:r:{run_id}`
      matching the PostgreSQL RLS policy added in migration `0030_jarvis_v2_agent_runtime`.
    - Never serialize secrets or SQLAlchemy sessions into graph state.

Dependencies:
    - langgraph

Used by:
    - agent_runtime/run_service.py
    - tests/agent_v2/test_graph.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal, TypedDict

from langgraph.graph import END, START, StateGraph


class AgentState(TypedDict, total=False):
    """Serializable LangGraph state for a single interactive or specialist run."""

    run_id: str
    conversation_id: str
    owner_id: str
    tenant_id: str
    user_text: str
    temporary: bool
    policy: dict[str, Any]
    context: dict[str, Any]
    allowed_tools: list[str]
    pending_calls: list[dict[str, Any]]
    pending_delegations: list[dict[str, Any]]
    pending_question: dict[str, Any] | None
    results: list[dict[str, Any]]
    evidence_by_id: dict[str, dict[str, Any]]
    executed_providers: list[str]
    delegated_tasks: list[dict[str, Any]]
    final_text: str
    warnings: list[str]
    step_count: int
    tool_call_count: int
    max_steps: int
    max_tool_calls: int
    outcome: Literal["tool", "delegate", "ask", "final", "failed"]
    status: str
    error_code: str | None


NodeFn = Callable[[AgentState], Awaitable[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class AgentGraphNodes:
    """Injected async node implementations keeping the graph testable without globals."""

    context: NodeFn
    model: NodeFn
    tools: NodeFn
    delegate: NodeFn
    await_input: NodeFn
    finalize: NodeFn


def scoped_thread_id(tenant_id: str, owner_id: str, run_id: str) -> str:
    """Build an RLS-compatible LangGraph checkpoint thread identifier."""
    return f"t:{tenant_id}:u:{owner_id}:r:{run_id}"


def choose_after_model(state: AgentState) -> str:
    """Route deterministically from the model node's structured outcome."""
    outcome = state.get("outcome", "final")
    steps = int(state.get("step_count") or 0)
    max_steps = int(state.get("max_steps") or 32)
    if steps >= max_steps and outcome in {"tool", "delegate"}:
        return "finalize"
    return {
        "tool": "tools",
        "delegate": "delegate",
        "ask": "await_input",
        "final": "finalize",
        "failed": "finalize",
    }.get(outcome, "finalize")


def build_personal_agent_graph(nodes: AgentGraphNodes, checkpointer: Any | None = None) -> Any:
    """Compile the JARVIS 2.0 LangGraph personal agent state machine."""
    graph = StateGraph(AgentState)
    graph.add_node("context", nodes.context)
    graph.add_node("model", nodes.model)
    graph.add_node("tools", nodes.tools)
    graph.add_node("delegate", nodes.delegate)
    graph.add_node("await_input", nodes.await_input)
    graph.add_node("finalize", nodes.finalize)

    graph.add_edge(START, "context")
    graph.add_edge("context", "model")
    graph.add_conditional_edges(
        "model",
        choose_after_model,
        {
            "tools": "tools",
            "delegate": "delegate",
            "await_input": "await_input",
            "finalize": "finalize",
        },
    )
    graph.add_edge("tools", "model")
    graph.add_edge("delegate", "model")
    # Release execution slot on durable clarification; resume starts a fresh turn/checkpoint.
    graph.add_edge("await_input", "finalize")
    graph.add_edge("finalize", END)
    return graph.compile(checkpointer=checkpointer)
