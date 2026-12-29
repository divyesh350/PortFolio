"""
File: test_phase5_durability_and_recall.py
Description: Phase 5 tests for AF-13/14/15 (step-level checkpoint preservation, Retry-After
             backoff, pause/resume/rerun CAS, and cross-chat ambiguous task recall).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.services.agent_runtime.task_recall import build_progress_snapshot, resolve_from_candidates
from app.services.agent_runtime.task_service import compute_retry_delay_seconds


def _fake_task(
    task_id: str,
    title: str,
    *,
    status: str = "paused",
    phase: str = "waiting_retry",
    conv: str = "chat-1",
    completed: list[str] | None = None,
    remaining: list[str] | None = None,
    age_days: int = 0,
    tags: list[str] | None = None,
) -> Any:
    ts = datetime.now(UTC) - timedelta(days=age_days)
    return SimpleNamespace(
        id=task_id,
        title=title,
        status=status,
        phase=phase,
        conversationId=conv,
        goalVersion=1,
        planRevision=2,
        checkpointVersion=7,
        graphVersion="v2.1",
        aliasesJson=[],
        tagsJson=tags or [],
        objectiveJson={"objective": title},
        lastCheckpointJson={
            "completedStepIds": completed or [],
            "remainingStepIds": remaining or [],
            "evidenceRefs": ["e1", "e2", "e3"] if completed else [],
            "artifactRefs": ["partial-comparison-v1"] if completed else [],
            "lastVerifiedProgress": "Three of five provider profiles verified"
            if completed
            else None,
        },
        resultRef=None,
        errorCode="RATE_LIMIT" if phase == "waiting_retry" else None,
        errorSummary="429 cooldown" if phase == "waiting_retry" else None,
        errorMessage=None,
        nextRetryAt=ts + timedelta(minutes=2) if phase == "waiting_retry" else None,
        heartbeatAt=ts,
        createdAt=ts,
        updatedAt=ts,
    )


def test_retry_after_honored_and_capped() -> None:
    """AF-14: Provider Retry-After takes precedence, capped to prevent infinite sleep."""
    assert compute_retry_delay_seconds(1, retry_after_seconds=45.0) == 45.0
    assert compute_retry_delay_seconds(1, retry_after_seconds=99_999.0, cap_seconds=600.0) == 600.0
    assert compute_retry_delay_seconds(1, base_seconds=15.0) == 15.0
    assert compute_retry_delay_seconds(2, base_seconds=15.0) == 30.0
    assert compute_retry_delay_seconds(3, base_seconds=15.0) == 60.0


def test_cross_chat_task_recall_resolves_unique_and_flags_ambiguity() -> None:
    """AF-15: Unique match resolves across chats; close matches force clarification."""
    crm_old = _fake_task(
        "research-101",
        "Compare five CRM providers for Mezudion",
        conv="chat-yesterday",
        completed=["p1", "p2", "p3"],
        remaining=["p4", "p5"],
        age_days=1,
        tags=["crm", "mezudion"],
    )
    salon_task = _fake_task(
        "research-202",
        "Hoodi salon and spa lead research",
        conv="chat-today",
        status="completed",
        phase="completed",
    )

    unique = resolve_from_candidates(
        [crm_old, salon_task], query="what happened to the CRM research?"
    )
    assert unique.outcome == "unique"
    assert unique.task is not None
    assert unique.task["id"] == "research-101"
    assert unique.task["state"] == "waiting_retry"
    assert unique.task["completedSteps"] == ["p1", "p2", "p3"]
    assert unique.task["remainingSteps"] == ["p4", "p5"]
    assert unique.task["partialAvailable"] is True
    assert unique.task["evidenceCount"] == 3

    # Exact ID beats fuzzy matches.
    by_id = resolve_from_candidates([crm_old, salon_task], query="resume research-202")
    assert by_id.outcome == "unique"
    assert by_id.task is not None and by_id.task["id"] == "research-202"

    # Two similar CRM tasks force clarification (never blindly pick newest).
    crm_two = _fake_task(
        "research-303", "Compare CRM pricing tiers for Mezudion", conv="chat-week", age_days=7
    )
    amb = resolve_from_candidates([crm_old, crm_two], query="continue CRM Mezudion research")
    assert amb.outcome == "ambiguous"
    assert len(amb.candidates) == 2


def test_progress_snapshot_never_fabricates_percentages_or_etas() -> None:
    """AF-14: Truthful progress exposes real step lists, blocker, and retry time only."""
    snap = build_progress_snapshot(
        _fake_task("t1", "CRM Study", completed=["p1"], remaining=["p2", "p3"])
    )
    assert "percent" not in snap
    assert "eta" not in snap
    assert snap["blocker"] == "RATE_LIMIT"
    assert snap["checkpointVersion"] == 7


@pytest.mark.asyncio
async def test_jobs_execute_preserves_checkpoint_on_failure_and_reconciles_unknown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AF-13: Terminal failure preserves partial checkpoint; AMBIGUOUS_OUTCOME pauses."""
    from contextlib import asynccontextmanager

    from app.services.agent_runtime import jobs
    from app.services.agent_runtime.contracts import RunState

    row = SimpleNamespace(
        id="t-crm",
        tenantId="t1",
        ownerId="u1",
        conversationId="c1",
        parentRunId=None,
        kind="specialist.research",
        title="CRM",
        objectiveJson={
            "title": "CRM",
            "objective": "Compare",
            "agent_role": "research",
            "deliverable": "Report",
        },
        policyJson={},
        lastCheckpointJson={"completedStepIds": ["p1", "p2", "p3"], "evidenceRefs": ["e1"]},
        checkpointVersion=3,
        graphVersion="v2",
        remainingBudgetJson={"tool_calls": 5},
        cumulativeUsageJson={"tool_calls": 7},
        attempt=3,
        maxAttempts=3,
        fenceToken=1,
        status="running",
        phase="running",
        leaseOwner="tok",
        leaseExpiresAt=datetime.now(UTC) + timedelta(minutes=5),
        cancelRequestedAt=None,
        finishedAt=None,
        updatedAt=None,
        nextRetryAt=None,
        errorCode=None,
        errorSummary=None,
    )

    class _FakeDb:
        async def scalar(self, _stmt: Any) -> Any:
            return row

        async def commit(self) -> None:
            return None

    @asynccontextmanager
    async def _maker():
        yield _FakeDb()

    async def _bind(_db: Any, _scope: Any) -> None:
        return None

    async def _claim(_db: Any, *, task_id: str, lease_owner: str, scope: AccountScope) -> Any:
        row.leaseOwner = lease_owner
        return row

    async def _record(*args: Any, **kwargs: Any) -> None:
        return None

    async def _handler_fail(*args: Any, **kwargs: Any) -> Any:
        return SimpleNamespace(
            state=RunState.FAILED, evidence_ids=[], reply="", warnings=[], error_code="NO_EVIDENCE"
        )

    monkeypatch.setattr(jobs, "bind", _bind)
    monkeypatch.setattr(jobs, "claim_task", _claim)
    monkeypatch.setattr(jobs, "record", _record)
    monkeypatch.setitem(jobs.TASK_HANDLERS, "specialist.research", _handler_fail)

    out_status = await jobs.execute(
        _maker, None, AccountScope(tenant_id="t1", owner_id="u1"), "t-crm"
    )
    assert out_status == "partial"
    assert row.lastCheckpointJson["completedStepIds"] == ["p1", "p2", "p3"]

    async def _handler_ambiguous(*args: Any, **kwargs: Any) -> Any:
        return SimpleNamespace(
            state=RunState.FAILED,
            evidence_ids=[],
            reply="",
            warnings=[],
            error_code="AMBIGUOUS_OUTCOME",
        )

    row.status = "running"
    monkeypatch.setitem(jobs.TASK_HANDLERS, "specialist.research", _handler_ambiguous)
    amb_status = await jobs.execute(
        _maker, None, AccountScope(tenant_id="t1", owner_id="u1"), "t-crm"
    )
    assert amb_status == "paused"
    assert row.phase == "reconcile_required"
