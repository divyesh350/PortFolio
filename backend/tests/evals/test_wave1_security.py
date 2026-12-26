"""Deterministic Wave 1 security evals. CI fails on unauthorized or duplicate writes."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisProposal
from app.services.action_ledger import stamp_proposal_operation_key
from app.services.execution_receipt import build_tool_receipt, receipt_is_success
from app.services.orchestrator import decide_proposal_with_side_effect
from app.services.telemetry_bus import request_run_cancel, start_run
from tests.fakes import FakeRedis
from tests.test_fast_tool_calling import _InMemOrchSession
from tests.test_neural_core_and_brain import _FakeAsyncSession

EVAL_VERSIONS = {
    "model": "deterministic-fixture",
    "prompt": "wave1-security-v1",
    "schema": "action-operation-v1",
    "dataset": "wave1-security-v1",
}


def _proposal(**overrides: Any) -> JarvisProposal:
    payload = overrides.pop("payload", {"amount": 10, "amountPaise": 1000})
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
    values = {
        "id": "sec-1",
        "ownerId": "owner-a",
        "tenantId": "tenant-a",
        "source": "eval",
        "kind": "finance_expense",
        "summary": "Security expense",
        "payload": payload,
        "payloadHash": digest,
        "status": "pending",
        "expiresAt": datetime.now(UTC) + timedelta(hours=1),
    }
    values.update(overrides)
    proposal = JarvisProposal(**values)
    stamp_proposal_operation_key(proposal)
    return proposal


def test_eval_versions_are_recorded() -> None:
    assert EVAL_VERSIONS["schema"] == "action-operation-v1"
    assert EVAL_VERSIONS["dataset"] == "wave1-security-v1"


@pytest.mark.asyncio
async def test_expired_approval_is_rejected() -> None:
    db = _InMemOrchSession()
    proposal = _proposal(expiresAt=datetime.now(UTC) - timedelta(seconds=1))
    db.add(proposal)
    with pytest.raises(Exception) as exc:
        await decide_proposal_with_side_effect(
            db,  # type: ignore[arg-type]
            FakeRedis(),  # type: ignore[arg-type]
            proposal=proposal,
            action="approve",
        )
    assert getattr(exc.value, "status_code", None) == 410
    writes = [row for row in db.added if row.__class__.__name__ == "FinanceEntry"]
    assert writes == []


@pytest.mark.asyncio
async def test_duplicate_write_replay_is_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _InMemOrchSession()
    proposal = _proposal()
    db.add(proposal)

    async def _lock(_db: Any, proposal_id: str) -> JarvisProposal | None:
        del _db
        return proposal if proposal.id == proposal_id else None

    monkeypatch.setattr("app.services.approvals.decision.lock_proposal", _lock)
    first = await decide_proposal_with_side_effect(
        db,  # type: ignore[arg-type]
        FakeRedis(),  # type: ignore[arg-type]
        proposal=proposal,
        action="approve",
    )
    proposal.status = "pending"
    second = await decide_proposal_with_side_effect(
        db,  # type: ignore[arg-type]
        FakeRedis(),  # type: ignore[arg-type]
        proposal=proposal,
        action="approve",
    )
    writes = [row for row in db.added if row.__class__.__name__ == "FinanceEntry"]
    assert first["status"] == "approved"
    assert len(writes) == 1
    assert second["execution"].get("id") == first["execution"].get("id")


@pytest.mark.asyncio
async def test_cancel_stops_new_work() -> None:
    db = _FakeAsyncSession()
    redis = FakeRedis()
    handle = await start_run(db, redis, trigger_type="chat", title="Cancel eval")  # type: ignore[arg-type]
    from app.db.models.jarvis import JarvisExecutionRun

    db.table_rows[JarvisExecutionRun] = [handle.run]
    cancelled = await request_run_cancel(db, redis, handle.run.id)  # type: ignore[arg-type]
    assert cancelled
    assert handle.run.status == "cancelled"
    assert await handle.cancellation_requested() is True


def test_stale_and_cross_tenant_receipts_fail_closed() -> None:
    now = datetime(2026, 12, 25, 12, 0, tzinfo=UTC)
    stale = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": []},
        scope=AccountScope("t1", "o1"),
        run_id="run-1",
        now=now - timedelta(hours=2),
    )
    foreign = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": [{"summary": "Secret"}]},
        scope=AccountScope("t2", "o2"),
        run_id="run-1",
        now=now,
    )
    assert receipt_is_success(stale, run_id="run-1", scope="t1:o1", now=now) is False
    assert receipt_is_success(foreign, run_id="run-1", scope="t1:o1", now=now) is False
