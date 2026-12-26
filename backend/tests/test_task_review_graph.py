"""Task-only LangGraph interrupt, honest verification, recovery, and storage gates."""

from __future__ import annotations

import pytest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from app.core.storage_guard import (
    graph_runs_allowed,
    graph_storage_forecast,
    graph_storage_warning,
)
from app.services.approvals import task_review_graph as trg
from app.services.approvals.task_review_graph import compile_task_review_graph
from app.services.feature_flags import langgraph_task_review_enabled


def test_flag_defaults_off() -> None:
    assert langgraph_task_review_enabled() is False


def test_storage_forecast_warns_and_stops_optional_runs() -> None:
    cap = 1_000
    assert graph_storage_warning(750, cap) is True
    assert graph_runs_allowed(849, cap) is True
    assert graph_runs_allowed(850, cap) is False
    forecast = graph_storage_forecast(
        avg_checkpoint_bytes=8_192,
        writes_per_run=6,
        runs_per_day=40,
    )
    assert forecast["bytesPerRun"] == 49_152
    assert forecast["bytesPerDay"] == 1_966_080
    assert forecast["daysToWarnAtEmpty"] > 0


async def test_pause_resume_and_restart_verify_only_with_observed_match() -> None:
    saver = InMemorySaver()
    graph = compile_task_review_graph(saver)
    config = {"configurable": {"thread_id": "thread-review-1"}}
    paused = await graph.ainvoke(
        {"proposal_id": "p1", "revision": 1, "executed": False, "verified": False},
        config=config,
    )
    interrupts = getattr(paused, "interrupts", None) or paused.get("__interrupt__")
    assert interrupts
    restarted = compile_task_review_graph(saver)
    snapshot = await restarted.aget_state(config)
    assert snapshot.next
    resumed = await restarted.ainvoke(
        Command(
            resume={
                "decisionId": "dec-1",
                "action": "approve",
                "revision": 2,
                "proposalStatus": "approved",
                "receiptMatches": True,
                "observedMatches": True,
            }
        ),
        config=config,
    )
    value = getattr(resumed, "value", resumed)
    assert value["verified"] is True
    assert value["status"] == "verified"
    assert value["decision_id"] == "dec-1"


async def test_verify_node_refuses_unobserved_or_mismatched_outcomes() -> None:
    for resume_payload, expected_status in (
        (
            {"proposalStatus": "approved", "receiptMatches": True, "observedMatches": False},
            "mismatch",
        ),
        (
            {"proposalStatus": "approved", "receiptMatches": True, "observedMatches": None},
            "readback_pending",
        ),
        (
            {"proposalStatus": "approved", "receiptMatches": False, "observedMatches": True},
            "reconcile",
        ),
        (
            {"proposalStatus": "queued", "receiptMatches": True, "observedMatches": True},
            "queued",
        ),
        (
            {"proposalStatus": "failed", "receiptMatches": True, "observedMatches": True},
            "failed",
        ),
        (
            {"proposalStatus": "expired", "receiptMatches": True, "observedMatches": True},
            "expired",
        ),
        (
            {"proposalStatus": "cancelled", "receiptMatches": True, "observedMatches": True},
            "cancelled",
        ),
    ):
        saver = InMemorySaver()
        graph = compile_task_review_graph(saver)
        config = {"configurable": {"thread_id": f"thread-{expected_status}"}}
        await graph.ainvoke(
            {"proposal_id": f"p-{expected_status}", "revision": 1, "executed": False},
            config=config,
        )
        resumed = await graph.ainvoke(
            Command(
                resume={
                    "decisionId": f"dec-{expected_status}",
                    "action": "approve",
                    "revision": 1,
                    "alreadyExecuted": True,
                    **resume_payload,
                }
            ),
            config=config,
        )
        value = getattr(resumed, "value", resumed)
        assert value["verified"] is False, expected_status
        assert value["status"] == expected_status


async def test_reject_terminates_without_verification() -> None:
    saver = InMemorySaver()
    graph = compile_task_review_graph(saver)
    config = {"configurable": {"thread_id": "thread-reject-1"}}
    await graph.ainvoke(
        {"proposal_id": "p2", "revision": 1, "executed": False, "verified": False},
        config=config,
    )
    resumed = await graph.ainvoke(
        Command(resume={"decisionId": "dec-2", "action": "reject", "revision": 1}),
        config=config,
    )
    value = getattr(resumed, "value", resumed)
    assert value.get("verified") is not True
    assert value.get("status") == "rejected"
    assert value.get("executed") is not True


async def test_already_executed_resumes_into_verification_only() -> None:
    saver = InMemorySaver()
    graph = compile_task_review_graph(saver)
    config = {"configurable": {"thread_id": "thread-verify-1"}}
    await graph.ainvoke(
        {"proposal_id": "p3", "revision": 3, "executed": False, "verified": False},
        config=config,
    )
    resumed = await graph.ainvoke(
        Command(
            resume={
                "decisionId": "dec-3",
                "action": "approve",
                "revision": 3,
                "alreadyExecuted": True,
                "proposalStatus": "approved",
                "receiptMatches": True,
                "observedMatches": True,
            }
        ),
        config=config,
    )
    value = getattr(resumed, "value", resumed)
    assert value["verified"] is True
    assert value.get("executed") is not True


async def test_production_saver_failure_marks_unavailable_instead_of_memory_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LANGGRAPH_TASK_REVIEW", "true")
    await trg.start_graph_runtime(
        "postgresql://invalid:invalid@127.0.0.1:1/never_exists",
        allow_memory_fallback=False,
    )
    try:
        assert trg.DURABLE_REVIEW_UNAVAILABLE is True
        assert trg.is_durable_review_available() is False
        with pytest.raises(RuntimeError, match="unavailable"):
            trg.get_compiled_graph()
    finally:
        await trg.stop_graph_runtime()
