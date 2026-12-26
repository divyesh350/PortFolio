"""Task-only LangGraph interrupt, recovery, and storage gates."""

from __future__ import annotations

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from app.core.storage_guard import (
    graph_runs_allowed,
    graph_storage_forecast,
    graph_storage_warning,
)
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


async def test_pause_resume_and_restart_keep_one_review() -> None:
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
        Command(resume={"decisionId": "dec-1", "action": "approve", "revision": 2}),
        config=config,
    )
    value = getattr(resumed, "value", resumed)
    assert value["verified"] is True
    assert value["decision_id"] == "dec-1"
    again = await restarted.ainvoke(
        Command(resume={"decisionId": "dec-1", "action": "approve", "revision": 2}),
        config=config,
    )
    again_value = getattr(again, "value", again)
    assert again_value.get("verified") is True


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
    assert value.get("status") == "reject"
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
            }
        ),
        config=config,
    )
    value = getattr(resumed, "value", resumed)
    assert value["verified"] is True
    assert value.get("executed") is not True
