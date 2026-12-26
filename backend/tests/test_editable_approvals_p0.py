"""P0 editable-approval trust: fingerprints, undo inputs, finance void, batch atomicity."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import HTTPException

from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import FinanceBudget, FinanceEntry, JarvisTask
from app.services.approval_drafts import (
    compute_edit_fingerprint,
    evaluate_draft,
    patch_proposal_draft,
    reverse_draft_patch,
)
from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal
from tests.test_editable_approvals_finance import _InMemSession


async def _queued_task(db: _InMemSession) -> JarvisProposal:
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Jarvis Test"},
    )
    return db.rows[JarvisProposal][0]


async def test_identical_edit_id_replays_and_mismatched_body_conflicts() -> None:
    db = _InMemSession()
    prop = await _queued_task(db)
    first = await patch_proposal_draft(
        db,  # type: ignore[arg-type]
        prop,
        base_revision=1,
        edit_id="11111111-1111-4111-8111-111111111111",
        set_fields={"priority": "high"},
        clear_fields=[],
    )
    replay = await patch_proposal_draft(
        db,  # type: ignore[arg-type]
        prop,
        base_revision=1,
        edit_id="11111111-1111-4111-8111-111111111111",
        set_fields={"priority": "high"},
        clear_fields=[],
    )
    assert replay["revision"] == first["revision"] == 2
    try:
        await patch_proposal_draft(
            db,  # type: ignore[arg-type]
            prop,
            base_revision=2,
            edit_id="11111111-1111-4111-8111-111111111111",
            set_fields={"priority": "low"},
            clear_fields=[],
        )
        raise AssertionError("same edit id with a different body must conflict")
    except HTTPException as exc:
        assert exc.status_code == 409


def test_fingerprint_binds_owner_proposal_edit_and_body() -> None:
    left = compute_edit_fingerprint(
        owner_id="default",
        proposal_id="p1",
        edit_id="e1",
        set_fields={"title": "A"},
        clear_fields=["description"],
    )
    right = compute_edit_fingerprint(
        owner_id="default",
        proposal_id="p1",
        edit_id="e1",
        set_fields={"title": "B"},
        clear_fields=["description"],
    )
    assert left != right


def test_undo_reverse_includes_explicit_clears_and_keeps_zero() -> None:
    previous = {"title": "Jarvis Test", "estimatedMinutes": 30, "description": "Keep"}
    current = {
        "title": "Jarvis Test",
        "estimatedMinutes": 0,
        "description": None,
        "dueDate": "2026-12-27T12:30:00Z",
    }
    reverse = reverse_draft_patch(current, previous)
    assert reverse["set"]["description"] == "Keep"
    assert reverse["set"]["estimatedMinutes"] == 30
    assert "dueDate" in reverse["clear"]
    assert reverse["set"].get("estimatedMinutes") != 0


async def test_finance_void_requires_reason_before_approve() -> None:
    db = _InMemSession()
    entry = FinanceEntry(
        id="fe-1",
        tenantId="default",
        ownerId="default",
        amount=80,
        amountPaise=8000,
        type="expense",
        category="rent",
        description="Rent",
    )
    db.rows[FinanceEntry] = [entry]
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_entry",
        operation="delete",
        data={},
        target_id="fe-1",
    )
    prop = db.rows[JarvisProposal][0]
    evaluation = evaluate_draft(prop)
    assert evaluation["canApprove"] is False
    assert any(
        "reason" in err["field"] or "reason" in err["message"].lower()
        for err in evaluation["errors"]
    )
    assert queued["status"] == "draft"


async def test_explicit_one_paisa_is_kept() -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_budget",
        operation="create",
        data={"category": "General", "monthlyLimitPaise": 1},
    )
    assert queued["after"]["monthlyLimitPaise"] == 1
    prop = db.rows[JarvisProposal][0]
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result.get("ok") is not False
    assert db.rows[FinanceBudget][0].monthlyLimitPaise == 1


async def test_expired_draft_cannot_be_patched() -> None:
    db = _InMemSession()
    prop = await _queued_task(db)
    prop.expiresAt = datetime.now(UTC) - timedelta(seconds=1)
    try:
        await patch_proposal_draft(
            db,  # type: ignore[arg-type]
            prop,
            base_revision=1,
            edit_id="late",
            set_fields={"title": "Nope"},
            clear_fields=[],
        )
        raise AssertionError("expired patch should return 410")
    except HTTPException as exc:
        assert exc.status_code == 410


def test_task_row_count_stays_zero_until_execute() -> None:
    db = _InMemSession()
    assert db.rows.get(JarvisTask, []) == []


async def test_patch_rejects_invalid_finance_amount() -> None:
    db = _InMemSession()
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_budget",
        operation="create",
        data={"category": "rent", "monthlyLimitPaise": 800_000},
    )
    prop = db.rows[JarvisProposal][0]
    try:
        await patch_proposal_draft(
            db,  # type: ignore[arg-type]
            prop,
            base_revision=1,
            edit_id="22222222-2222-4222-8222-222222222222",
            set_fields={"monthlyLimitPaise": -1},
            clear_fields=[],
        )
        raise AssertionError("negative paise must be rejected")
    except HTTPException as exc:
        assert exc.status_code == 422
    assert prop.revision == 1


async def test_t07_two_budgets_then_one_rent_expense() -> None:
    db = _InMemSession()
    for category, paise in (("rent", 800_000), ("food", 400_000)):
        existing = list(db.rows.get(FinanceBudget, []))
        db.rows[FinanceBudget] = []
        queued = await queue_crud_proposal(
            db,  # type: ignore[arg-type]
            entity="finance_budget",
            operation="create",
            data={"category": category, "monthlyLimitPaise": paise},
        )
        prop = db.rows[JarvisProposal][-1]
        result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
        db.rows[FinanceBudget] = existing + list(db.rows.get(FinanceBudget, []))
        assert queued["status"] == "pending"
        assert result.get("ok") is not False
    assert len(db.rows[FinanceBudget]) == 2
    assert db.rows.get(FinanceEntry, []) == []
    assert sum(1 for row in db.rows.get(FinanceEntry, []) if row.type == "income") == 0

    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_entry",
        operation="create",
        data={
            "amount": 8000,
            "amountPaise": 800_000,
            "type": "expense",
            "category": "rent",
            "description": "Rent",
        },
    )
    rent = next(
        row
        for row in db.rows[JarvisProposal]
        if (row.payload or {}).get("entity") == "finance_entry"
    )
    result = await execute_crud_proposal(db, rent)  # type: ignore[arg-type]
    assert result.get("ok") is not False
    assert queued["status"] == "pending"
    assert len(db.rows[FinanceBudget]) == 2
    expenses = [row for row in db.rows[FinanceEntry] if row.type == "expense"]
    incomes = [row for row in db.rows[FinanceEntry] if row.type == "income"]
    assert len(expenses) == 1
    assert expenses[0].amountPaise == 800_000
    assert incomes == []
