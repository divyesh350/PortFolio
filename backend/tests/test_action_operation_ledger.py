"""ActionOperation ledger: operationKey, idempotent writes, unknown on timeout."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisProposal
from app.db.models.workflow import ActionOperation
from app.services.action_ledger import (
    mark_operation_unknown,
    operation_key_for,
    reserve_operation,
    stamp_proposal_operation_key,
)
from app.services.orchestrator import decide_proposal_with_side_effect
from tests.fakes import FakeRedis
from tests.test_fast_tool_calling import _InMemOrchSession


def _proposal(**overrides: Any) -> JarvisProposal:
    payload = overrides.pop("payload", {"amount": 10, "amountPaise": 1000})
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
    values = {
        "id": "prop-1",
        "ownerId": "owner-a",
        "tenantId": "tenant-a",
        "source": "test",
        "kind": "finance_expense",
        "summary": "Test expense",
        "payload": payload,
        "payloadHash": digest,
        "status": "pending",
        "expiresAt": datetime.now(UTC) + timedelta(hours=1),
    }
    values.update(overrides)
    return JarvisProposal(**values)


def test_stamp_proposal_operation_key_is_stable_and_scoped() -> None:
    proposal = _proposal()
    stamp_proposal_operation_key(proposal)
    first = proposal.operationKey
    stamp_proposal_operation_key(proposal)
    assert first
    assert proposal.operationKey == first
    other = _proposal(id="prop-2", tenantId="tenant-b")
    stamp_proposal_operation_key(other)
    assert other.operationKey != first
    assert operation_key_for(proposal) == first


@pytest.mark.asyncio
async def test_duplicate_reserve_does_not_create_second_operation() -> None:
    db = _InMemOrchSession()
    proposal = _proposal()
    stamp_proposal_operation_key(proposal)
    first = await reserve_operation(db, proposal, actor_id="owner-a")  # type: ignore[arg-type]
    second = await reserve_operation(db, proposal, actor_id="owner-a")  # type: ignore[arg-type]
    assert first.operationKey == proposal.operationKey
    assert second.id == first.id
    rows = [row for row in db.added if isinstance(row, ActionOperation)]
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_ambiguous_timeout_marks_unknown_without_retry() -> None:
    db = _InMemOrchSession()
    proposal = _proposal()
    stamp_proposal_operation_key(proposal)
    operation = await reserve_operation(db, proposal, actor_id="owner-a")  # type: ignore[arg-type]
    operation.status = "dispatching"
    await mark_operation_unknown(db, operation, error_code="timeout")  # type: ignore[arg-type]
    assert operation.status == "unknown"
    replay = await reserve_operation(db, proposal, actor_id="owner-a")  # type: ignore[arg-type]
    assert replay.status == "unknown"
    assert replay.id == operation.id
    from app.services.action_ledger import replay_result

    blocked = replay_result(replay)
    assert blocked is not None
    assert blocked["status"] == "unknown"


@pytest.mark.asyncio
async def test_expired_approval_cannot_execute() -> None:
    db = _InMemOrchSession()
    proposal = _proposal(expiresAt=datetime.now(UTC) - timedelta(seconds=5))
    stamp_proposal_operation_key(proposal)
    db.add(proposal)
    with pytest.raises(Exception) as exc:
        await decide_proposal_with_side_effect(
            db,  # type: ignore[arg-type]
            FakeRedis(),  # type: ignore[arg-type]
            proposal=proposal,
            action="approve",
        )
    assert getattr(exc.value, "status_code", None) == 410
    assert proposal.status == "expired"


@pytest.mark.asyncio
async def test_duplicate_approval_does_not_repeat_finance_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _InMemOrchSession()
    proposal = _proposal()
    stamp_proposal_operation_key(proposal)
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
    assert first["status"] == "approved"
    writes = [row for row in db.added if row.__class__.__name__ == "FinanceEntry"]
    assert len(writes) == 1
    proposal.status = "pending"
    second = await decide_proposal_with_side_effect(
        db,  # type: ignore[arg-type]
        FakeRedis(),  # type: ignore[arg-type]
        proposal=proposal,
        action="approve",
    )
    writes_after = [row for row in db.added if row.__class__.__name__ == "FinanceEntry"]
    assert len(writes_after) == 1
    assert second["execution"].get("id") == first["execution"].get("id")
    assert AccountScope(proposal.tenantId, proposal.ownerId).owner_id == "owner-a"
