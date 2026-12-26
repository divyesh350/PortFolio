"""Task-only LangGraph review interrupt. Checkpoints cannot grant permission."""

from __future__ import annotations

import logging
import secrets
from typing import Any, Literal, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import resolve_account_scope
from app.db.models.jarvis import JarvisProposal, JarvisWorkflowThread
from app.services.feature_flags import langgraph_task_review_enabled

logger = logging.getLogger(__name__)

WORKFLOW_VERSION = "task-review-v1"
GRAPH = None
CHECKPOINTER = None
POOL = None
TERMINAL_ACTIONS = {"reject", "expire", "cancel"}


class TaskReviewState(TypedDict, total=False):
    proposal_id: str
    revision: int
    decision_id: str | None
    action: str | None
    executed: bool
    verified: bool
    status: str
    already_executed: bool


def _draft_node(state: TaskReviewState) -> TaskReviewState:
    # Repeat-safe read of the proposal identity. The proposal row stays authoritative.
    return {
        "proposal_id": str(state.get("proposal_id") or ""),
        "revision": int(state.get("revision") or 1),
        "status": "drafted",
        "executed": False,
        "verified": False,
    }


def _review_node(state: TaskReviewState) -> TaskReviewState:
    decision = interrupt(
        {
            "proposalId": state.get("proposal_id"),
            "revision": state.get("revision"),
            "instruction": "Review the current task draft. Approval is recorded separately.",
        }
    )
    payload = decision if isinstance(decision, dict) else {"decisionId": str(decision)}
    return {
        "decision_id": str(payload.get("decisionId") or ""),
        "action": str(payload.get("action") or "approve"),
        "revision": int(payload.get("revision") or state.get("revision") or 1),
        "already_executed": bool(payload.get("alreadyExecuted")),
    }


def _route_after_review(
    state: TaskReviewState,
) -> Literal["execute", "verify", "terminate"]:
    action = str(state.get("action") or "approve")
    if action in TERMINAL_ACTIONS:
        return "terminate"
    if state.get("already_executed"):
        return "verify"
    return "execute"


def _execute_node(state: TaskReviewState) -> TaskReviewState:
    # Execution stays in the decision service. The graph only records progress.
    return {"executed": True, "status": str(state.get("action") or "approve")}


def _verify_node(state: TaskReviewState) -> TaskReviewState:
    return {"verified": True, "status": "verified"}


def _terminate_node(state: TaskReviewState) -> TaskReviewState:
    return {
        "executed": False,
        "verified": False,
        "status": str(state.get("action") or "cancelled"),
    }


def compile_task_review_graph(checkpointer: Any | None = None) -> Any:
    builder = StateGraph(TaskReviewState)
    builder.add_node("draft", _draft_node)
    builder.add_node("review", _review_node)
    builder.add_node("execute", _execute_node)
    builder.add_node("verify", _verify_node)
    builder.add_node("terminate", _terminate_node)
    builder.add_edge(START, "draft")
    builder.add_edge("draft", "review")
    builder.add_conditional_edges(
        "review",
        _route_after_review,
        {"execute": "execute", "verify": "verify", "terminate": "terminate"},
    )
    builder.add_edge("execute", "verify")
    builder.add_edge("verify", END)
    builder.add_edge("terminate", END)
    return builder.compile(checkpointer=checkpointer or InMemorySaver())


def get_compiled_graph() -> Any:
    global GRAPH
    if GRAPH is None:
        GRAPH = compile_task_review_graph(CHECKPOINTER)
    return GRAPH


async def start_graph_runtime(database_url_sync: str) -> None:
    """Keep one AsyncPostgresSaver pool for process lifetime when the flag is on."""
    global CHECKPOINTER, GRAPH, POOL
    if not langgraph_task_review_enabled():
        GRAPH = compile_task_review_graph(InMemorySaver())
        return
    try:
        from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
        from psycopg.rows import dict_row
        from psycopg_pool import AsyncConnectionPool

        POOL = AsyncConnectionPool(
            conninfo=database_url_sync,
            kwargs={"autocommit": True, "row_factory": dict_row},
            open=False,
        )
        await POOL.open()
        CHECKPOINTER = AsyncPostgresSaver(POOL)
        GRAPH = compile_task_review_graph(CHECKPOINTER)
    except Exception as exc:
        logger.warning("Task review graph fell back to memory checkpoints: %s", type(exc).__name__)
        GRAPH = compile_task_review_graph(InMemorySaver())


async def stop_graph_runtime() -> None:
    global POOL, GRAPH, CHECKPOINTER
    if POOL is not None:
        await POOL.close()
    POOL = None
    GRAPH = None
    CHECKPOINTER = None


async def issue_thread_for_proposal(
    db: AsyncSession, proposal: JarvisProposal
) -> JarvisWorkflowThread | None:
    if not langgraph_task_review_enabled():
        return None
    from app.core.storage_guard import get_database_size_bytes, graph_runs_allowed

    try:
        used = await get_database_size_bytes(db)
        if not graph_runs_allowed(used):
            return None
    except Exception:
        pass
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    if (
        str(payload.get("entity") or "") != "task"
        or str(payload.get("operation") or "") != "create"
    ):
        return None
    scope = resolve_account_scope()
    thread = JarvisWorkflowThread(
        threadId=secrets.token_urlsafe(24),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        sessionId=proposal.sessionId,
        proposalId=proposal.id,
        workflowVersion=WORKFLOW_VERSION,
        status="paused",
    )
    db.add(thread)
    await db.flush()
    graph = get_compiled_graph()
    await graph.ainvoke(
        {
            "proposal_id": proposal.id,
            "revision": int(proposal.revision or 1),
            "executed": False,
            "verified": False,
        },
        config={"configurable": {"thread_id": thread.threadId}},
    )
    return thread


async def resume_thread_after_decision(
    db: AsyncSession,
    *,
    proposal: JarvisProposal,
    decision_id: str,
    action: str,
    revision: int,
) -> dict[str, Any] | None:
    if not langgraph_task_review_enabled():
        return None
    scope = resolve_account_scope()
    thread = (
        await db.execute(
            select(JarvisWorkflowThread).where(
                JarvisWorkflowThread.proposalId == proposal.id,
                JarvisWorkflowThread.tenantId == scope.tenant_id,
                JarvisWorkflowThread.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if thread is None:
        return None
    if thread.workflowVersion != WORKFLOW_VERSION:
        return {"status": "version_mismatch"}
    if thread.status in {"verified", "rejected", "cancelled", "expired"}:
        return {
            "threadId": thread.threadId,
            "status": thread.status,
            "executedOnce": True,
            "duplicate": True,
        }
    current_revision = int(proposal.revision or 1)
    if int(revision) != current_revision:
        return {
            "threadId": thread.threadId,
            "status": "stale",
            "executedOnce": False,
        }
    graph = get_compiled_graph()
    config = {"configurable": {"thread_id": thread.threadId}}
    snapshot = await graph.aget_state(config)
    already_executed = proposal.status in {"approved", "rejected", "failed", "queued"}
    if not snapshot.next:
        recovered = {
            "threadId": thread.threadId,
            "status": proposal.status,
            "executedOnce": already_executed,
            "recovered": True,
        }
        thread.status = (
            "verified" if proposal.status == "approved" else str(proposal.status or "paused")
        )
        thread.decisionId = decision_id
        await db.flush()
        return recovered
    result = await graph.ainvoke(
        Command(
            resume={
                "decisionId": decision_id,
                "action": action,
                "revision": revision,
                "alreadyExecuted": already_executed,
            }
        ),
        config=config,
    )
    thread.decisionId = decision_id
    if action in TERMINAL_ACTIONS or proposal.status in {"rejected", "expired"}:
        thread.status = "rejected" if action == "reject" else action
    else:
        thread.status = "verified" if already_executed or action == "approve" else "resumed"
    await db.flush()
    return {"threadId": thread.threadId, "result": result, "executedOnce": already_executed}
