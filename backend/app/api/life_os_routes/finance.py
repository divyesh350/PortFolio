"""Life OS finance."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.api.life_os_routes.errors import commit_life_os_write
from app.core.utils import get_redis, owned, resolve_account_scope, stamp_scope
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    RecurringCommitment,
)
from app.services.finance_amounts import parse_finance_amount
from app.services.life_os_crud import invalidate_life_os_snapshot_cache

router = APIRouter()


class FinanceBudgetCreate(BaseModel):
    category: str
    monthlyLimitPaise: int


class FinanceBudgetUpdate(BaseModel):
    monthlyLimitPaise: int | None = None
    isActive: bool | None = None


class FinanceEntryCreate(BaseModel):
    amount: float
    amountPaise: int
    type: str  # "income" | "expense"
    category: str
    description: str
    date: datetime | None = None


class FinanceEntryUpdate(BaseModel):
    amount: float | None = None
    amountPaise: int | None = None
    type: str | None = None
    category: str | None = None
    description: str | None = None
    date: datetime | None = None
    voidedAt: datetime | None = None
    voidReason: str | None = None


class CommitmentCreate(BaseModel):
    title: str
    category: str
    amountPaise: int
    dayOfMonth: int
    note: str | None = None


class CommitmentUpdate(BaseModel):
    title: str | None = None
    category: str | None = None
    amountPaise: int | None = None
    dayOfMonth: int | None = None
    isActive: bool | None = None
    note: str | None = None


def serialize_finance_budget(b: FinanceBudget) -> dict[str, Any]:
    return {
        "id": b.id,
        "category": b.category,
        "monthlyLimitPaise": b.monthlyLimitPaise,
        "isActive": b.isActive,
        "createdAt": b.createdAt.isoformat(),
        "updatedAt": b.updatedAt.isoformat(),
    }


def serialize_finance_entry(e: FinanceEntry) -> dict[str, Any]:
    return {
        "id": e.id,
        "amount": e.amount,
        "amountPaise": e.amountPaise,
        "type": e.type,
        "category": e.category,
        "description": e.description,
        "date": e.date.isoformat(),
        "voidedAt": e.voidedAt.isoformat() if e.voidedAt else None,
        "voidReason": e.voidReason,
        "createdAt": e.createdAt.isoformat(),
        "updatedAt": e.updatedAt.isoformat(),
    }


def serialize_commitment(c: RecurringCommitment) -> dict[str, Any]:
    return {
        "id": c.id,
        "title": c.title,
        "category": c.category,
        "amountPaise": c.amountPaise,
        "dayOfMonth": c.dayOfMonth,
        "isActive": c.isActive,
        "note": c.note,
        "createdAt": c.createdAt.isoformat(),
        "updatedAt": c.updatedAt.isoformat(),
    }


@router.get("/finance/budgets")
async def list_budgets(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(FinanceBudget)
                .where(*owned(FinanceBudget, scope))
                .order_by(FinanceBudget.category.asc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_finance_budget(r) for r in rows]


@router.post("/finance/budgets", status_code=201)
async def create_budget(
    payload: FinanceBudgetCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    existing = (
        await db.execute(
            select(FinanceBudget).where(
                FinanceBudget.category == payload.category,
                *owned(FinanceBudget, scope),
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Budget for '{payload.category}' already exists"
        )
    try:
        parsed = parse_finance_amount(
            {"monthlyLimitPaise": payload.monthlyLimitPaise}, allow_missing=False
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if parsed is None:
        raise HTTPException(status_code=422, detail="Enter an amount in rupees")
    budget = stamp_scope(
        FinanceBudget(category=payload.category, monthlyLimitPaise=parsed.paise),
        scope,
    )
    db.add(budget)
    await commit_life_os_write(db, action="Budget")
    await db.refresh(budget)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_finance_budget(budget)


@router.patch("/finance/budgets/{budget_id}")
async def update_budget(
    budget_id: str,
    payload: FinanceBudgetUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    budget = (
        await db.execute(
            select(FinanceBudget).where(
                FinanceBudget.id == budget_id,
                *owned(FinanceBudget, scope),
            )
        )
    ).scalar_one_or_none()
    if not budget:
        raise HTTPException(status_code=404, detail="Budget not found")
    updates = payload.model_dump(exclude_unset=True)
    if "monthlyLimitPaise" in updates:
        try:
            parsed = parse_finance_amount(
                {"monthlyLimitPaise": updates["monthlyLimitPaise"]}, allow_missing=False
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if parsed is None:
            raise HTTPException(status_code=422, detail="Enter an amount in rupees")
        updates["monthlyLimitPaise"] = parsed.paise
    for field, val in updates.items():
        setattr(budget, field, val)
    await commit_life_os_write(db, action="Budget")
    await db.refresh(budget)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_finance_budget(budget)


@router.delete("/finance/budgets/{budget_id}")
async def delete_budget(
    budget_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    budget = (
        await db.execute(
            select(FinanceBudget).where(
                FinanceBudget.id == budget_id,
                *owned(FinanceBudget, scope),
            )
        )
    ).scalar_one_or_none()
    if not budget:
        raise HTTPException(status_code=404, detail="Budget not found")
    await db.delete(budget)
    await commit_life_os_write(db, action="Budget")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}


@router.get("/finance/entries")
async def list_finance_entries(
    _: SignedInAdmin,
    db: DatabaseSession,
    type: str | None = None,
    category: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    query = (
        select(FinanceEntry)
        .where(*owned(FinanceEntry, scope))
        .order_by(desc(FinanceEntry.date))
        .limit(limit)
    )
    if type:
        query = query.where(FinanceEntry.type == type)
    if category:
        query = query.where(FinanceEntry.category == category)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_finance_entry(r) for r in rows]


@router.post("/finance/entries", status_code=201)
async def create_finance_entry(
    payload: FinanceEntryCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    try:
        parsed = parse_finance_amount(
            {"amount": payload.amount, "amountPaise": payload.amountPaise},
            allow_missing=False,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if parsed is None:
        raise HTTPException(status_code=422, detail="Enter an amount in rupees")
    entry = stamp_scope(
        FinanceEntry(
            amount=parsed.rupees,
            amountPaise=parsed.paise,
            type=payload.type,
            category=payload.category,
            description=payload.description,
            date=payload.date or datetime.now(),
        ),
        scope,
    )
    db.add(entry)
    await commit_life_os_write(db, action="Finance entry")
    await db.refresh(entry)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_finance_entry(entry)


@router.patch("/finance/entries/{entry_id}")
async def update_finance_entry(
    entry_id: str,
    payload: FinanceEntryUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    entry = (
        await db.execute(
            select(FinanceEntry).where(
                FinanceEntry.id == entry_id,
                *owned(FinanceEntry, scope),
            )
        )
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Finance entry not found")
    updates = payload.model_dump(exclude_unset=True)
    if "amount" in updates or "amountPaise" in updates:
        try:
            parsed = parse_finance_amount(updates, allow_missing=False)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if parsed is None:
            raise HTTPException(status_code=422, detail="Enter an amount in rupees")
        updates["amount"] = parsed.rupees
        updates["amountPaise"] = parsed.paise
    for field, val in updates.items():
        setattr(entry, field, val)
    await commit_life_os_write(db, action="Finance entry")
    await db.refresh(entry)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_finance_entry(entry)


@router.delete("/finance/entries/{entry_id}")
async def delete_finance_entry(
    entry_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    entry = (
        await db.execute(
            select(FinanceEntry).where(
                FinanceEntry.id == entry_id,
                *owned(FinanceEntry, scope),
            )
        )
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Finance entry not found")
    entry.voidedAt = datetime.now(UTC)
    entry.voidReason = entry.voidReason or "Voided from Life OS"
    await commit_life_os_write(db, action="Finance entry")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}


@router.get("/finance/commitments")
async def list_commitments(
    _: SignedInAdmin,
    db: DatabaseSession,
    active_only: bool = True,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    query = select(RecurringCommitment).where(*owned(RecurringCommitment, scope))
    if active_only:
        query = query.where(RecurringCommitment.isActive.is_(True))
    query = query.order_by(RecurringCommitment.dayOfMonth.asc())
    rows = (await db.execute(query)).scalars().all()
    return [serialize_commitment(r) for r in rows]


@router.post("/finance/commitments", status_code=201)
async def create_commitment(
    payload: CommitmentCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    try:
        parsed = parse_finance_amount({"amountPaise": payload.amountPaise}, allow_missing=False)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if parsed is None:
        raise HTTPException(status_code=422, detail="Enter an amount in rupees")
    commitment = stamp_scope(
        RecurringCommitment(
            title=payload.title,
            category=payload.category,
            amountPaise=parsed.paise,
            dayOfMonth=payload.dayOfMonth,
            note=payload.note,
        ),
        scope,
    )
    db.add(commitment)
    await commit_life_os_write(db, action="Commitment")
    await db.refresh(commitment)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_commitment(commitment)


@router.patch("/finance/commitments/{commitment_id}")
async def update_commitment(
    commitment_id: str,
    payload: CommitmentUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    commitment = (
        await db.execute(
            select(RecurringCommitment).where(
                RecurringCommitment.id == commitment_id,
                *owned(RecurringCommitment, scope),
            )
        )
    ).scalar_one_or_none()
    if not commitment:
        raise HTTPException(status_code=404, detail="Commitment not found")
    updates = payload.model_dump(exclude_unset=True)
    if "amountPaise" in updates:
        try:
            parsed = parse_finance_amount(
                {"amountPaise": updates["amountPaise"]}, allow_missing=False
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if parsed is None:
            raise HTTPException(status_code=422, detail="Enter an amount in rupees")
        updates["amountPaise"] = parsed.paise
    for field, val in updates.items():
        setattr(commitment, field, val)
    await commit_life_os_write(db, action="Commitment")
    await db.refresh(commitment)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_commitment(commitment)


@router.delete("/finance/commitments/{commitment_id}")
async def delete_commitment(
    commitment_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    commitment = (
        await db.execute(
            select(RecurringCommitment).where(
                RecurringCommitment.id == commitment_id,
                *owned(RecurringCommitment, scope),
            )
        )
    ).scalar_one_or_none()
    if not commitment:
        raise HTTPException(status_code=404, detail="Commitment not found")
    await db.delete(commitment)
    await commit_life_os_write(db, action="Commitment")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}
