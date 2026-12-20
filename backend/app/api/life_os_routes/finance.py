"""Life OS finance."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    RecurringCommitment,
)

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
    rows = (
        (await db.execute(select(FinanceBudget).order_by(FinanceBudget.category.asc())))
        .scalars()
        .all()
    )
    return [serialize_finance_budget(r) for r in rows]


@router.post("/finance/budgets", status_code=201)
async def create_budget(
    payload: FinanceBudgetCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    existing = (
        await db.execute(select(FinanceBudget).where(FinanceBudget.category == payload.category))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Budget for '{payload.category}' already exists"
        )
    budget = FinanceBudget(category=payload.category, monthlyLimitPaise=payload.monthlyLimitPaise)
    db.add(budget)
    await db.commit()
    await db.refresh(budget)
    return serialize_finance_budget(budget)


@router.patch("/finance/budgets/{budget_id}")
async def update_budget(
    budget_id: str,
    payload: FinanceBudgetUpdate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    budget = (
        await db.execute(select(FinanceBudget).where(FinanceBudget.id == budget_id))
    ).scalar_one_or_none()
    if not budget:
        raise HTTPException(status_code=404, detail="Budget not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(budget, field, val)
    await db.commit()
    await db.refresh(budget)
    return serialize_finance_budget(budget)


@router.delete("/finance/budgets/{budget_id}")
async def delete_budget(
    budget_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    budget = (
        await db.execute(select(FinanceBudget).where(FinanceBudget.id == budget_id))
    ).scalar_one_or_none()
    if not budget:
        raise HTTPException(status_code=404, detail="Budget not found")
    await db.delete(budget)
    await db.commit()
    return {"success": True}


@router.get("/finance/entries")
async def list_finance_entries(
    _: SignedInAdmin,
    db: DatabaseSession,
    type: str | None = None,
    category: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = select(FinanceEntry).order_by(desc(FinanceEntry.date)).limit(limit)
    if type:
        query = query.where(FinanceEntry.type == type)
    if category:
        query = query.where(FinanceEntry.category == category)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_finance_entry(r) for r in rows]


@router.post("/finance/entries", status_code=201)
async def create_finance_entry(
    payload: FinanceEntryCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    entry = FinanceEntry(
        amount=payload.amount,
        amountPaise=payload.amountPaise,
        type=payload.type,
        category=payload.category,
        description=payload.description,
        date=payload.date or datetime.now(),
    )
    db.add(entry)
    await db.commit()
    await db.refresh(entry)
    return serialize_finance_entry(entry)


@router.patch("/finance/entries/{entry_id}")
async def update_finance_entry(
    entry_id: str,
    payload: FinanceEntryUpdate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    entry = (
        await db.execute(select(FinanceEntry).where(FinanceEntry.id == entry_id))
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Finance entry not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(entry, field, val)
    await db.commit()
    await db.refresh(entry)
    return serialize_finance_entry(entry)


@router.delete("/finance/entries/{entry_id}")
async def delete_finance_entry(
    entry_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    entry = (
        await db.execute(select(FinanceEntry).where(FinanceEntry.id == entry_id))
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Finance entry not found")
    await db.delete(entry)
    await db.commit()
    return {"success": True}


@router.get("/finance/commitments")
async def list_commitments(
    _: SignedInAdmin,
    db: DatabaseSession,
    active_only: bool = True,
) -> list[dict[str, Any]]:
    query = select(RecurringCommitment)
    if active_only:
        query = query.where(RecurringCommitment.isActive.is_(True))
    query = query.order_by(RecurringCommitment.dayOfMonth.asc())
    rows = (await db.execute(query)).scalars().all()
    return [serialize_commitment(r) for r in rows]


@router.post("/finance/commitments", status_code=201)
async def create_commitment(
    payload: CommitmentCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    commitment = RecurringCommitment(
        title=payload.title,
        category=payload.category,
        amountPaise=payload.amountPaise,
        dayOfMonth=payload.dayOfMonth,
        note=payload.note,
    )
    db.add(commitment)
    await db.commit()
    await db.refresh(commitment)
    return serialize_commitment(commitment)


@router.patch("/finance/commitments/{commitment_id}")
async def update_commitment(
    commitment_id: str,
    payload: CommitmentUpdate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    commitment = (
        await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    ).scalar_one_or_none()
    if not commitment:
        raise HTTPException(status_code=404, detail="Commitment not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(commitment, field, val)
    await db.commit()
    await db.refresh(commitment)
    return serialize_commitment(commitment)


@router.delete("/finance/commitments/{commitment_id}")
async def delete_commitment(
    commitment_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    commitment = (
        await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    ).scalar_one_or_none()
    if not commitment:
        raise HTTPException(status_code=404, detail="Commitment not found")
    await db.delete(commitment)
    await db.commit()
    return {"success": True}
