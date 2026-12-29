"""Task-only LangGraph review interrupt. Checkpoints cannot grant permission."""

from __future__ import annotations

import contextlib
import logging
import secrets
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Literal, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, resolve_account_scope
from app.db.models.jarvis import JarvisProposal, JarvisWorkflowThread
from app.services.approvals.verification import (
    read_back_task_for_verification,
    review_outcome,
    verify_receipt_matches,
)
from app.services.feature_flags import agent_v2_enabled, langgraph_task_review_enabled

logger = logging.getLogger(__name__)

WORKFLOW_VERSION = "task-review-v1"
GRAPH = None
CHECKPOINTER = None
POOL = None
DURABLE_REVIEW_UNAVAILABLE = False
TERMINAL_ACTIONS = frozenset({"reject", "expire", "cancel"})
NON_VERIFY_STATUSES = frozenset(
    {"queued", "executing", "failed", "rejected", "expired", "cancelled"}
)
FINAL_THREAD_STATUSES = frozenset({"verified", "rejected", "cancelled", "expired"})


class TaskReviewState(TypedDict, total=False):
    proposal_id: str
    revision: int
    decision_id: str | None
    action: str | None
    executed: bool
    verified: bool
    status: str
    already_executed: bool
    receipt_matches: bool | None
    observed_matches: bool | None
    diffs: list[dict[str, Any]]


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
        "status": str(payload.get("proposalStatus") or ""),
        "receipt_matches": payload.get("receiptMatches"),
        "observed_matches": payload.get("observedMatches"),
        "diffs": list(payload.get("diffs") or []),
    }


def _route_after_review(
    state: TaskReviewState,
) -> Literal["execute", "verify", "terminate"]:
    action = str(state.get("action") or "approve")
    status = str(state.get("status") or "").lower()
    if action in TERMINAL_ACTIONS or status in {"rejected", "expired", "cancelled", "failed"}:
        return "terminate"
    if status in {"queued", "executing"}:
        return "verify"
    if state.get("already_executed"):
        return "verify"
    return "execute"


def _execute_node(state: TaskReviewState) -> TaskReviewState:
    # Execution stays in the decision service. The graph only records progress.
    return {"executed": True, "status": str(state.get("status") or "approved")}


def _verify_node(state: TaskReviewState) -> TaskReviewState:
    status = str(state.get("status") or "").lower()
    if not status and state.get("action") == "approve":
        status = "approved"
    outcome = review_outcome(
        status,
        state.get("receipt_matches"),
        state.get("observed_matches"),
    )
    return {
        "verified": outcome == "verified",
        "status": outcome,
        "diffs": list(state.get("diffs") or []),
    }


def _terminate_node(state: TaskReviewState) -> TaskReviewState:
    action = str(state.get("action") or "cancelled")
    status = str(state.get("status") or "")
    normalized = (
        status
        if status in {"rejected", "expired", "cancelled", "failed"}
        else ("rejected" if action == "reject" else action)
    )
    return {
        "executed": False,
        "verified": False,
        "status": normalized,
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


def get_checkpointer() -> Any | None:
    """Return the shared process-lifetime LangGraph checkpointer when available."""
    return CHECKPOINTER


def is_durable_review_available() -> bool:
    return langgraph_task_review_enabled() and not DURABLE_REVIEW_UNAVAILABLE and GRAPH is not None


def get_compiled_graph() -> Any:
    global GRAPH
    if DURABLE_REVIEW_UNAVAILABLE and langgraph_task_review_enabled():
        raise RuntimeError("Durable task review runtime is unavailable.")
    if GRAPH is None:
        GRAPH = compile_task_review_graph(CHECKPOINTER)
    return GRAPH


class ScopedAsyncPostgresSaver(AsyncPostgresSaver):
    """AsyncPostgresSaver that binds transaction-local RLS scope per cursor checkout.

    Migration 0030 enables FORCE ROW LEVEL SECURITY on checkpoints, checkpoint_blobs,
    and checkpoint_writes. Without setting app.current_tenant_id / app.current_owner_id
    on each pooled connection, writes for non-default accounts fail with RLS errors.
    """

    @asynccontextmanager
    async def _cursor(self, *, pipeline: bool = False) -> AsyncGenerator[Any, None]:
        from langgraph.checkpoint.postgres import _ainternal
        from psycopg.rows import dict_row
        from psycopg_pool import AsyncConnectionPool

        from app.core.utils import get_current_owner_id, get_current_tenant_id

        tid = get_current_tenant_id()
        oid = get_current_owner_id()
        lock = contextlib.nullcontext() if isinstance(self.conn, AsyncConnectionPool) else self.lock
        async with lock, _ainternal.get_connection(self.conn) as conn, conn.transaction():
            await conn.execute(
                "SELECT set_config('app.current_tenant_id', %s, true), "
                "set_config('app.current_owner_id', %s, true)",
                (tid, oid),
            )
            async with conn.cursor(binary=True, row_factory=dict_row) as cur:
                yield cur


async def start_graph_runtime(
    database_url_sync: str,
    *,
    allow_memory_fallback: bool = False,
) -> None:
    """Keep one AsyncPostgresSaver pool for process lifetime when durable graphs are active.

    Initialized whenever either `LANGGRAPH_TASK_REVIEW` or `JARVIS_AGENT_RUNTIME=v2` is enabled
    so V2 graphs receive a scoped PostgreSQL checkpointer independently of approval review flags.
    In production (`allow_memory_fallback=False`), a saver startup failure marks durable review
    and durable checkpointing unavailable instead of silently creating volatile memory state.
    """
    global CHECKPOINTER, GRAPH, POOL, DURABLE_REVIEW_UNAVAILABLE
    DURABLE_REVIEW_UNAVAILABLE = False
    review_enabled = langgraph_task_review_enabled()
    need_durable_saver = review_enabled or agent_v2_enabled()
    if not need_durable_saver:
        CHECKPOINTER = None
        GRAPH = compile_task_review_graph(InMemorySaver())
        return
    try:
        from psycopg.rows import dict_row
        from psycopg_pool import AsyncConnectionPool

        POOL = AsyncConnectionPool(
            conninfo=database_url_sync,
            kwargs={"autocommit": True, "row_factory": dict_row},
            open=False,
        )
        await POOL.open(wait=True, timeout=5.0)
        CHECKPOINTER = ScopedAsyncPostgresSaver(POOL)
        await CHECKPOINTER.setup()
        GRAPH = compile_task_review_graph(CHECKPOINTER if review_enabled else InMemorySaver())
    except Exception as exc:
        if POOL is not None:
            with contextlib.suppress(Exception):
                await POOL.close()
        if allow_memory_fallback:
            logger.warning(
                "Task review graph using isolated test memory saver: %s",
                type(exc).__name__,
            )
            CHECKPOINTER = InMemorySaver()
            GRAPH = compile_task_review_graph(CHECKPOINTER)
            return
        logger.error(
            "Task review graph durable saver unavailable: %s",
            type(exc).__name__,
        )
        POOL = None
        CHECKPOINTER = None
        GRAPH = None if review_enabled else compile_task_review_graph(InMemorySaver())
        DURABLE_REVIEW_UNAVAILABLE = True


def is_checkpointer_ready() -> bool:
    """Return True when the shared LangGraph checkpointer is initialized and healthy."""
    return CHECKPOINTER is not None and not DURABLE_REVIEW_UNAVAILABLE


async def stop_graph_runtime() -> None:
    global POOL, GRAPH, CHECKPOINTER, DURABLE_REVIEW_UNAVAILABLE
    if POOL is not None:
        await POOL.close()
    POOL = None
    GRAPH = None
    CHECKPOINTER = None
    DURABLE_REVIEW_UNAVAILABLE = False


async def issue_thread_for_proposal(
    db: AsyncSession, proposal: JarvisProposal
) -> JarvisWorkflowThread | None:
    if not langgraph_task_review_enabled() or DURABLE_REVIEW_UNAVAILABLE:
        return None
    from app.core.storage_guard import get_database_size_bytes, graph_runs_allowed

    try:
        used = await get_database_size_bytes(db)
        if not graph_runs_allowed(used):
            logger.warning("Task review graph admission paused: storage threshold exceeded")
            return None
    except Exception as exc:
        logger.warning(
            "Task review graph admission paused: storage check failed (%s)",
            type(exc).__name__,
        )
        return None
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    if (
        str(payload.get("entity") or "") != "task"
        or str(payload.get("operation") or "") != "create"
    ):
        return None
    scope = AccountScope(
        tenant_id=proposal.tenantId or resolve_account_scope().tenant_id,
        owner_id=proposal.ownerId or resolve_account_scope().owner_id,
    )
    thread = JarvisWorkflowThread(
        threadId=f"task_review:{scope.tenant_id}:{scope.owner_id}:{secrets.token_urlsafe(18)}",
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


async def mark_thread_resume_pending(
    db: AsyncSession,
    *,
    proposal: JarvisProposal,
    decision_id: str,
) -> JarvisWorkflowThread | None:
    """Persist a durable resume event inside the decision SQL transaction.

    Call with the same `AsyncSession` before commit so a crash between commit
    and ARQ delivery leaves `status='resume_pending'` recoverable by workers.
    """
    if not langgraph_task_review_enabled():
        return None
    scope = AccountScope(proposal.tenantId, proposal.ownerId)
    thread = (
        await db.execute(
            select(JarvisWorkflowThread).where(
                JarvisWorkflowThread.proposalId == proposal.id,
                JarvisWorkflowThread.tenantId == scope.tenant_id,
                JarvisWorkflowThread.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if thread is None or thread.status in FINAL_THREAD_STATUSES:
        return None
    thread.status = "resume_pending"
    thread.decisionId = decision_id
    thread.updatedAt = datetime.now(UTC)
    await db.flush()
    return thread


async def _evaluate_proposal_evidence(
    db: AsyncSession,
    proposal: JarvisProposal,
    *,
    scope: AccountScope,
    action: str,
    revision: int,
) -> tuple[str, bool, bool | None, list[dict[str, Any]]]:
    proposal_status = str(proposal.status or "").lower()
    if action in TERMINAL_ACTIONS or proposal_status in NON_VERIFY_STATUSES:
        outcome = review_outcome(
            "rejected" if action == "reject" else proposal_status or action,
            None,
            None,
        )
        return outcome, False, None, []
    receipt_matches, saved_id = verify_receipt_matches(
        proposal,
        scope=scope,
        expected_revision=revision,
    )
    observed_matches: bool | None = None
    diffs: list[dict[str, Any]] = []
    if receipt_matches and saved_id:
        payload = proposal.payload if isinstance(proposal.payload, dict) else {}
        expected_after = payload.get("after") if isinstance(payload.get("after"), dict) else {}
        observed_matches, diffs = await read_back_task_for_verification(
            db,
            task_id=saved_id,
            scope=scope,
            expected_after=expected_after,
        )
    outcome = review_outcome(proposal_status, receipt_matches, observed_matches)
    return outcome, receipt_matches, observed_matches, diffs


async def resume_thread_after_decision(
    db: AsyncSession,
    *,
    proposal: JarvisProposal,
    decision_id: str,
    action: str,
    revision: int,
    scope: AccountScope | None = None,
) -> dict[str, Any] | None:
    if not langgraph_task_review_enabled():
        return None
    if DURABLE_REVIEW_UNAVAILABLE:
        return {"status": "durable_review_unavailable", "executedOnce": False}
    active_scope = scope or AccountScope(proposal.tenantId, proposal.ownerId)
    thread = (
        await db.execute(
            select(JarvisWorkflowThread).where(
                JarvisWorkflowThread.proposalId == proposal.id,
                JarvisWorkflowThread.tenantId == active_scope.tenant_id,
                JarvisWorkflowThread.ownerId == active_scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if thread is None:
        return None
    if thread.workflowVersion != WORKFLOW_VERSION:
        return {"threadId": thread.threadId, "status": "version_mismatch"}
    if thread.status in FINAL_THREAD_STATUSES:
        return {
            "threadId": thread.threadId,
            "status": thread.status,
            "executedOnce": thread.status == "verified",
            "verified": thread.status == "verified",
            "duplicate": True,
        }
    current_revision = int(proposal.revision or 1)
    if int(revision) != current_revision:
        return {
            "threadId": thread.threadId,
            "status": "stale",
            "executedOnce": False,
        }

    outcome, receipt_matches, observed_matches, diffs = await _evaluate_proposal_evidence(
        db,
        proposal,
        scope=active_scope,
        action=action,
        revision=current_revision,
    )
    already_executed = proposal.status in {"approved", "rejected", "failed", "queued"}
    graph = get_compiled_graph()
    config = {"configurable": {"thread_id": thread.threadId}}
    snapshot = await graph.aget_state(config)
    if not snapshot.next:
        thread.status = outcome
        thread.decisionId = decision_id
        thread.updatedAt = datetime.now(UTC)
        await db.flush()
        return {
            "threadId": thread.threadId,
            "status": outcome,
            "verified": outcome == "verified",
            "diffs": diffs,
            "executedOnce": already_executed,
            "recovered": True,
        }

    result = await graph.ainvoke(
        Command(
            resume={
                "decisionId": decision_id,
                "action": action,
                "revision": current_revision,
                "alreadyExecuted": already_executed,
                "proposalStatus": proposal.status,
                "receiptMatches": receipt_matches,
                "observedMatches": observed_matches,
                "diffs": diffs,
            }
        ),
        config=config,
    )
    value = getattr(result, "value", result)
    graph_status = str(value.get("status") or outcome) if isinstance(value, dict) else outcome
    thread.decisionId = decision_id
    thread.status = graph_status
    thread.updatedAt = datetime.now(UTC)
    await db.flush()
    return {
        "threadId": thread.threadId,
        "status": graph_status,
        "verified": graph_status == "verified",
        "diffs": diffs,
        "result": value,
        "executedOnce": already_executed,
    }


async def recover_pending_task_reviews(
    db: AsyncSession, *, limit: int = 20
) -> list[dict[str, Any]]:
    """Recover interrupted reviews, paused expired proposals, and pending read-backs."""
    if not langgraph_task_review_enabled() or DURABLE_REVIEW_UNAVAILABLE:
        return []
    from app.db.session import apply_rls_scope

    stmt = (
        select(JarvisWorkflowThread)
        .where(JarvisWorkflowThread.status.in_(("resume_pending", "readback_pending", "paused")))
        .order_by(JarvisWorkflowThread.updatedAt.asc())
        .limit(limit)
    )
    if hasattr(db, "sync_session"):
        stmt = stmt.with_for_update(skip_locked=True)
    threads = (await db.execute(stmt)).scalars().all()
    outcomes: list[dict[str, Any]] = []
    for thread in threads:
        scope = AccountScope(thread.tenantId, thread.ownerId)
        await apply_rls_scope(db, tenant_id=scope.tenant_id, owner_id=scope.owner_id)
        proposal = (
            await db.execute(
                select(JarvisProposal).where(
                    JarvisProposal.id == thread.proposalId,
                    JarvisProposal.tenantId == thread.tenantId,
                    JarvisProposal.ownerId == thread.ownerId,
                )
            )
        ).scalar_one_or_none()
        if proposal is None:
            thread.status = "reconcile"
            thread.updatedAt = datetime.now(UTC)
            await db.flush()
            outcomes.append({"threadId": thread.threadId, "status": "reconcile"})
            continue
        # Only sweep paused threads if their proposal already exited pending.
        if thread.status == "paused" and proposal.status == "pending":
            continue
        if thread.status == "paused" and proposal.status in {
            "expired",
            "invalidated",
            "rejected",
            "cancelled",
        }:
            thread.status = "resume_pending"
        status_to_action = {
            "rejected": "reject",
            "expired": "expire",
            "invalidated": "cancel",
            "cancelled": "cancel",
        }
        action = status_to_action.get(str(proposal.status or "").lower(), "approve")
        resumed = await resume_thread_after_decision(
            db,
            proposal=proposal,
            decision_id=thread.decisionId or f"recover:{proposal.id}:{proposal.status}",
            action=action,
            revision=int(proposal.revision or 1),
            scope=scope,
        )
        if resumed is not None:
            outcomes.append(resumed)
    if outcomes:
        await db.commit()
    return outcomes
