"""Postgres checkpoint recovery for the task-review graph."""

from __future__ import annotations

import os

import pytest
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.types import Command
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.services.approvals.task_review_graph import compile_task_review_graph


def _sync_url() -> str | None:
    url = os.environ.get("JARVIS_TEST_POSTGRES_URL")
    if not url:
        return None
    return url.replace("postgresql+asyncpg://", "postgresql://")


@pytest.mark.asyncio
async def test_postgres_checkpoint_survives_recompile() -> None:
    sync_url = _sync_url()
    if not sync_url:
        pytest.skip("Set JARVIS_TEST_POSTGRES_URL to a disposable PostgreSQL instance")
    pool = AsyncConnectionPool(
        conninfo=sync_url,
        kwargs={"autocommit": True, "row_factory": dict_row},
        open=False,
    )
    await pool.open()
    try:
        saver = AsyncPostgresSaver(pool)
        await saver.setup()
        graph = compile_task_review_graph(saver)
        config = {"configurable": {"thread_id": "pg-thread-review-1"}}
        paused = await graph.ainvoke(
            {"proposal_id": "p-pg", "revision": 1, "executed": False, "verified": False},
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
                    "decisionId": "dec-pg",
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
        assert value["decision_id"] == "dec-pg"
    finally:
        await pool.close()
