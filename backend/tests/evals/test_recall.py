"""Run only with an operator-supplied private gold set and a prepared evaluation database."""

import json
import os
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.utils import AccountScope, account_context
from app.rag.hybrid_retriever import hybrid_retrieve


def recall_at_six(expected: set[str], ranked: list[str]) -> float:
    if not expected:
        raise ValueError("Each question needs a nonempty set of gold memory IDs")
    return len(expected.intersection(ranked[:6])) / len(expected)


def test_recall_counts_only_first_six_without_duplicates():
    assert recall_at_six({"a", "b"}, ["a", "a", "c", "d", "e", "f", "b"]) == 0.5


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
