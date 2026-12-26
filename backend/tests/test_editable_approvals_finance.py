"""Incident fixtures: planning conversation, 1-paisa fallback, silent budget upsert."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import FinanceBudget, FinanceEntry, RecurringCommitment
from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal
from app.services.neural.cashflow import parse_budget_worksheet, parse_cashflow_plan
from app.services.neural.intent import (
    classify_turn_intent,
    is_non_action_finance_statement,
    is_planning_only_finance_request,
)
from tests.fakes import FakeResult

PLAN_PROMPT = "Help me plan my monthly budget without creating any ledger transactions yet."


class _InMemSession:
    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.added: list[Any] = []

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def delete(self, obj: Any) -> None:
        lst = self.rows.get(type(obj), [])
        if obj in lst:
            lst.remove(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj

    async def scalar(self, stmt: Any) -> Any:
        result = await self.execute(stmt)
        return result.scalar_one_or_none()

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            entity = col_desc[0].get("entity")
            items = list(self.rows.get(entity, []))
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        return FakeResult(scalar=None, scalars_list=[])


def test_planning_survives_session_refresh() -> None:
    from app.services.finance_planning import handle_planning_turn

    ctx: dict[str, object] = {}
    opened = handle_planning_turn(PLAN_PROMPT, ctx)
    assert opened is not None
    refreshed = dict(ctx)
    number = handle_planning_turn("1", refreshed)
    assert number is not None
    assert "Planning only" in str(number["reply"])
    sheet = handle_planning_turn(
        "Take-home ₹23,300, rent ₹8,000, food ₹4,000.",
        refreshed,
    )
    assert sheet is not None
    assert refreshed.get("financePlanningOnly") is True
    plan = refreshed.get("financePlan")
    assert isinstance(plan, dict)
    assert plan["allocated"] == 12000
    assert plan["unallocated"] == 11300


def test_planning_prompt_is_not_a_ledger_write() -> None:
    assert is_planning_only_finance_request(PLAN_PROMPT) is True
    assert is_non_action_finance_statement(PLAN_PROMPT) is True
    assert classify_turn_intent(PLAN_PROMPT) in {"advice", "memory_input", "conversation"}
    assert parse_cashflow_plan(PLAN_PROMPT) is None


def test_budget_worksheet_allocates_without_ledger_writes() -> None:
    sheet = parse_budget_worksheet("Take-home ₹23,300, rent ₹8,000, food ₹4,000.")
    assert sheet is not None
    assert sheet["income"] == 23300
    assert sheet["allocated"] == 12000
    assert sheet["unallocated"] == 11300
    assert sheet["costs"]["rent"] == 8000
    assert sheet["costs"]["food"] == 4000


async def test_missing_amount_does_not_become_one_paisa() -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_entry",
        operation="create",
        data={"type": "expense", "category": "general", "description": "missing"},
    )
    assert queued.get("ok") is not False
    prop = db.rows[JarvisProposal][0]
    assert prop.status == "draft"
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result.get("ok") is False
    assert db.rows.get(FinanceEntry, []) == []


async def test_explicit_one_paisa_is_preserved() -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_entry",
        operation="create",
        data={
            "amount": 0.01,
            "amountPaise": 1,
            "type": "expense",
            "category": "general",
            "description": "explicit paisa",
        },
    )
    assert queued["status"] == "pending"
    prop = db.rows[JarvisProposal][0]
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result.get("ok") is not False
    entry = db.rows[FinanceEntry][0]
    assert entry.amountPaise == 1
    assert entry.amount == 0.01


async def test_budget_create_on_existing_category_is_update_review() -> None:
    existing = FinanceBudget(
        id="bud-food",
        tenantId="default",
        ownerId="default",
        category="food",
        monthlyLimitPaise=300_000,
        isActive=False,
    )
    db = _InMemSession({FinanceBudget: [existing]})
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="finance_budget",
        operation="create",
        data={"category": "food", "monthlyLimitPaise": 400_000},
    )
    assert queued["operation"] == "update"
    assert queued["before"]["monthlyLimitPaise"] == 300_000
    prop = db.rows[JarvisProposal][0]
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result["operation"] == "update"
    assert existing.monthlyLimitPaise == 400_000
    assert existing.isActive is False


async def test_zero_and_negative_amounts_do_not_write() -> None:
    db = _InMemSession()
    for data in (
        {"amount": 0, "type": "expense", "category": "general", "description": "zero"},
        {"amount": -10, "type": "expense", "category": "general", "description": "neg"},
        {"amount": True, "type": "expense", "category": "general", "description": "bool"},
        {"amount": 1.234, "type": "expense", "category": "general", "description": "frac"},
    ):
        queued = await queue_crud_proposal(
            db,  # type: ignore[arg-type]
            entity="finance_entry",
            operation="create",
            data=data,
        )
        assert queued.get("ok") is False or queued.get("status") == "draft"
    assert db.rows.get(FinanceEntry, []) == []
    assert db.rows.get(RecurringCommitment, []) == []
