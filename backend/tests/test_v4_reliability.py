"""JARVIS v4 unit tests: R02 LangChain provenance, R03 outcome matrix, R07 suggestions, R10 scorer."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from itertools import product
from typing import Any

import pytest
from pydantic import ValidationError

from app.db.models.jarvis import JarvisProposal
from app.services.approval_drafts import resolve_draft_datetimes
from app.services.approvals.interpretation import (
    TaskEditIntent,
    interpret_draft_edit_deterministic,
    interpret_draft_edit_with_provenance,
)
from app.services.approvals.suggestions import suggest_proposal_fields
from app.services.approvals.verification import review_outcome
from scripts.obscura_benchmark import ATTEMPTS_PER_CELL, ENGINES, FIXTURES, PHASES, score


class _FakeStructuredRunnable:
    def __init__(self, handler: Any) -> None:
        self._handler = handler
        self.calls = 0

    async def ainvoke(self, messages: Any) -> Any:
        self.calls += 1
        return await self._handler(messages)


class _FakeStructuredModel:
    def __init__(self, handler: Any) -> None:
        self.runnable = _FakeStructuredRunnable(handler)
        self.bound_schema: Any = None

    def with_structured_output(self, schema: Any) -> _FakeStructuredRunnable:
        self.bound_schema = schema
        return self.runnable


def test_review_outcome_matrix() -> None:
    assert review_outcome("approved", True, True) == "verified"
    assert review_outcome("approved", True, False) == "mismatch"
    assert review_outcome("approved", True, None) == "readback_pending"
    assert review_outcome("approved", False, True) == "reconcile"
    for value in ("queued", "failed", "rejected", "expired", "cancelled", "executing", "pending"):
        assert review_outcome(value, True, True) == value


def test_deterministic_literal_and_edge_cases() -> None:
    # Literal text must not trigger priority or due date extraction.
    literal = interpret_draft_edit_deterministic('Set description to "High priority tomorrow"')
    assert literal is not None
    assert literal.set == {"description": "High priority tomorrow"}
    assert literal.resolveTime is None

    # Explicit clear with low priority.
    cleared = interpret_draft_edit_deterministic("Keep the priority low and remove the due date")
    assert cleared is not None
    assert cleared.set.get("priority") == "low"
    assert "dueDate" in cleared.clear
    assert cleared.resolveTime is None

    # Ambiguous time without AM/PM asks clarification.
    ambig = interpret_draft_edit_deterministic("Kal 6 baje rakhna")
    assert ambig is not None
    assert ambig.unresolved
    assert "AM or PM" in ambig.unresolved[0]

    # Gujarati evening resolves to 18:00.
    guj = interpret_draft_edit_deterministic("કાલે સાંજે ૬ વાગ્યે રાખો")
    assert guj is not None
    assert guj.resolveTime is not None
    assert "18:00" in guj.resolveTime["expression"]

    # Financial literal guard: category only, never amount.
    fin = interpret_draft_edit_deterministic(
        "Don't change the amount, only change the category to Food"
    )
    assert fin is not None
    assert fin.set == {"category": "Food"}
    assert "amount" not in fin.set

    # Ordinary chat returns None so user is never trapped in draft editor.
    assert interpret_draft_edit_deterministic("What did I ask you yesterday?") is None
    assert interpret_draft_edit_deterministic("What's on my calendar?") is None


async def test_structured_model_invocation_and_provenance() -> None:
    async def ok_handler(_messages: Any) -> TaskEditIntent:
        return TaskEditIntent(
            intent="edit",
            priority="high",
            due_expression="tomorrow at 6pm",
            generate_description=True,
        )

    model = _FakeStructuredModel(ok_handler)
    res = await interpret_draft_edit_with_provenance(
        "Add a description, make it high priority and set tomorrow at 6 PM",
        entity="task",
        kind="life_os_crud",
        model_override=model,
    )
    assert model.runnable.calls == 1
    assert model.bound_schema is TaskEditIntent
    assert res.path == "langchain"
    assert res.reason_code == "ok"
    assert res.interpretation is not None
    assert res.interpretation.set["priority"] == "high"
    assert "dueDate" in res.interpretation.set
    assert "description" in res.interpretation.generate


async def test_structured_model_failure_reason_codes() -> None:
    async def raise_not_impl(_messages: Any) -> Any:
        raise NotImplementedError("no bind_tools")

    async def raise_timeout(_messages: Any) -> Any:
        raise TimeoutError("timed out")

    async def bad_payload(_messages: Any) -> dict[str, Any]:
        return {"intent": "edit", "extra_injected": "bad"}

    for handler, expected_reason in (
        (raise_not_impl, "unsupported_schema"),
        (raise_timeout, "timeout"),
        (bad_payload, "invalid_result"),
    ):
        model = _FakeStructuredModel(handler)
        res = await interpret_draft_edit_with_provenance(
            "Make it high priority",
            entity="task",
            kind="life_os_crud",
            model_override=model,
        )
        assert res.path == "fallback"
        assert res.reason_code == expected_reason
        assert res.interpretation is not None
        assert res.interpretation.set["priority"] == "high"


async def test_structured_model_other_routes_to_chat() -> None:
    async def other_handler(_messages: Any) -> TaskEditIntent:
        return TaskEditIntent(intent="other")

    model = _FakeStructuredModel(other_handler)
    res = await interpret_draft_edit_with_provenance(
        "What's on my calendar?",
        entity="task",
        kind="life_os_crud",
        model_override=model,
    )
    assert res.path == "route_to_chat"
    assert res.interpretation is None


def test_task_edit_intent_forbids_extra_fields() -> None:
    with pytest.raises(ValidationError):
        TaskEditIntent.model_validate({"intent": "edit", "approve": True})


async def test_suggestions_contextual_and_truthfully_labeled() -> None:
    now = datetime.now(UTC)

    def _proposal(entity: str, title: str) -> JarvisProposal:
        return JarvisProposal(
            id=f"prop-{entity}",
            source="test",
            kind="life_os_crud",
            summary=title,
            revision=1,
            expiresAt=now + timedelta(hours=1),
            payload={"entity": entity, "operation": "create", "after": {"title": title}},
            payloadHash="hash",
        )

    interview = await suggest_proposal_fields(
        _proposal("task", "Prepare for Razorpay interview"),
        base_revision=1,
        fields=["description"],
        instruction="Add a description",
    )
    seo = await suggest_proposal_fields(
        _proposal("task", "Fix Fresh Pallet SEO"),
        base_revision=1,
        fields=["description"],
        instruction="Add a description",
    )
    rent = await suggest_proposal_fields(
        _proposal("recurring_commitment", "Monthly rent"),
        base_revision=1,
        fields=["note"],
        instruction="Add a note",
    )
    assert interview["source"] == "template"
    assert "API" in interview["suggestions"]["description"]
    assert "indexing" in seo["suggestions"]["description"]
    assert "payment status" in rent["suggestions"]["note"]
    assert interview["suggestions"]["description"] != seo["suggestions"]["description"]

    async def gen_handler(_messages: Any) -> dict[str, str]:
        return {"text": "Review API contracts and practice one production story."}

    model = _FakeStructuredModel(gen_handler)
    generated = await suggest_proposal_fields(
        _proposal("task", "Prepare for Razorpay interview"),
        base_revision=1,
        fields=["description"],
        instruction="Add a description",
        model_override=model,
    )
    assert generated["source"] == "generated"
    assert generated["sources"]["description"] == "generated"


def _make_benchmark_rows(
    *, obscura_ms: float = 100.0, obscura_rss: float = 70.0
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for provider, case, phase, attempt in product(
        ENGINES, FIXTURES, PHASES, range(ATTEMPTS_PER_CELL)
    ):
        rows.append(
            {
                "provider": provider,
                "actual_provider": provider,
                "case": case,
                "phase": phase,
                "attempt": attempt,
                "correct": True,
                "cleanup_ok": True,
                "ms": 100.0 if provider == "chromium" else obscura_ms,
                "rss_mib": 100.0 if provider == "chromium" else obscura_rss,
            }
        )
    return rows


def test_obscura_benchmark_scorer_gates() -> None:
    assert score(_make_benchmark_rows(obscura_ms=105.0, obscura_rss=75.0)) is True
    assert score(_make_benchmark_rows(obscura_ms=75.0, obscura_rss=105.0)) is True
    assert score(_make_benchmark_rows(obscura_ms=95.0, obscura_rss=90.0)) is False
    assert score(_make_benchmark_rows(obscura_ms=120.0, obscura_rss=70.0)) is False

    # Failed correctness returns False.
    bad_correct = _make_benchmark_rows(obscura_ms=50.0, obscura_rss=50.0)
    bad_correct[0]["correct"] = False
    assert score(bad_correct) is False

    # Fallback spoofing raises ValueError.
    spoofed = _make_benchmark_rows(obscura_ms=50.0, obscura_rss=50.0)
    spoofed[120]["actual_provider"] = "chromium"
    with pytest.raises(ValueError, match="invalid sample identity"):
        score(spoofed)

    # Incomplete suite raises ValueError.
    with pytest.raises(ValueError, match="incomplete benchmark"):
        score(_make_benchmark_rows()[:-1])

    # Duplicate key raises ValueError.
    dup = _make_benchmark_rows()
    dup[-1] = dict(dup[0])
    with pytest.raises(ValueError, match="invalid sample identity"):
        score(dup)


def test_manual_draft_datetime_round_trips_in_account_timezone() -> None:
    for data in (
        {"dueDate": "2026-12-27T18:00"},
        {"dueDate": "2026-12-27T18:00:00+05:30"},
        {"dueDate": "2026-12-27T12:30:00Z"},
    ):
        assert resolve_draft_datetimes("task", data)["dueDate"] == "2026-12-27T12:30:00Z"
    assert (
        resolve_draft_datetimes("task", {"dueDate": "2026-12-27T18:00"}, tz_name="UTC")["dueDate"]
        == "2026-12-27T18:00:00Z"
    )
    assert resolve_draft_datetimes("habit_log", {"logDate": "2026-12-27"}) == {
        "logDate": "2026-12-27"
    }
