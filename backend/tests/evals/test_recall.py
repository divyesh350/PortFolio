"""Run only with an operator-supplied private gold set and a prepared evaluation database."""

import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.utils import AccountScope, account_context
from app.rag.hybrid_retriever import hybrid_retrieve
from app.services.execution_receipt import build_tool_receipt, grounded_count

EVAL_VERSIONS = {
    "model": "deterministic-fixture",
    "prompt": "wave1-receipts-v1",
    "schema": "tool-receipt-v1",
    "dataset": "wave1-grounded-counts-v1",
}


def recall_at_six(expected: set[str], ranked: list[str]) -> float:
    if not expected:
        raise ValueError("Each question needs a nonempty set of gold memory IDs")
    return len(expected.intersection(ranked[:6])) / len(expected)


def test_recall_counts_only_first_six_without_duplicates():
    assert recall_at_six({"a", "b"}, ["a", "a", "c", "d", "e", "f", "b"]) == 0.5


def test_grounded_calendar_count_uses_successful_receipt_fixture() -> None:
    now = datetime(2026, 12, 25, 9, 0, tzinfo=UTC)
    receipt = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": [{"summary": "Standup"}, {"summary": "Review"}]},
        scope=AccountScope("eval", "owner"),
        run_id="eval-run",
        now=now,
    )
    assert EVAL_VERSIONS["schema"] == "tool-receipt-v1"
    assert grounded_count(receipt, field="events") == 2


def test_failed_receipt_cannot_ground_a_zero_count() -> None:
    now = datetime(2026, 12, 25, 9, 0, tzinfo=UTC)
    receipt = build_tool_receipt(
        tool="gmail_check_attention",
        result={"ok": False, "error": "timeout", "items": []},
        scope=AccountScope("eval", "owner"),
        run_id="eval-run",
        now=now,
    )
    assert grounded_count(receipt, field="items") is None


@pytest.mark.skipif(
    not (os.getenv("JARVIS_RECALL_GOLD") and os.getenv("JARVIS_RECALL_DATABASE_URL")),
    reason="Private recall dataset and evaluation database required",
)
async def test_personal_recall():
    dataset = json.loads(Path(os.environ["JARVIS_RECALL_GOLD"]).read_text())  # noqa: ASYNC240
    scope = AccountScope(dataset["tenantId"], dataset["ownerId"])
    questions = dataset["questions"]
    if len({case["query"] for case in questions}) < 30:
        pytest.fail("Supply at least 30 distinct questions")
    engine = create_async_engine(os.environ["JARVIS_RECALL_DATABASE_URL"], hide_parameters=True)
    scores = []
    try:
        with account_context(scope.tenant_id, scope.owner_id):
            async with async_sessionmaker(engine)() as db:
                for case in questions:
                    result = await hybrid_retrieve(db, case["query"], top_k=6, scope=scope)
                    scores.append(recall_at_six(set(case["ids"]), [chunk.id for chunk in result]))
    finally:
        await engine.dispose()
    score = sum(scores) / len(scores)
    if score < 0.9:
        pytest.fail(f"Recall@6 {score:.1%} is below 90%")
