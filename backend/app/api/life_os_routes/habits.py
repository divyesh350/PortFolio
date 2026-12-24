"""Life OS habits."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.api.life_os_routes.errors import commit_life_os_write
from app.core.utils import get_redis, owned, resolve_account_scope, stamp_scope
from app.db.models.life_os import (
    HabitDefinition,
    HabitLog,
)
from app.services.life_os_crud import invalidate_life_os_snapshot_cache

router = APIRouter()


class HabitCreate(BaseModel):
    name: str
    description: str | None = None
    targetDays: int = 7
    cadence: str = "daily"
    scheduledDays: list[str] = []
    targetPerWeek: int = 7
    areaId: str | None = None
    goalId: str | None = None


class HabitUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    targetDays: int | None = None
    cadence: str | None = None
    scheduledDays: list[str] | None = None
    targetPerWeek: int | None = None
    areaId: str | None = None
    goalId: str | None = None
    isActive: bool | None = None
    sortOrder: int | None = None


class HabitLogCreate(BaseModel):
    habitName: str | None = None
    logDate: date | None = None
    completed: bool = True
    notes: str | None = None


def serialize_habit(h: HabitDefinition) -> dict[str, Any]:
    return {
        "id": h.id,
        "name": h.name,
        "description": h.description,
        "targetDays": h.targetDays,
        "cadence": h.cadence,
        "scheduledDays": h.scheduledDays,
        "targetPerWeek": h.targetPerWeek,
        "areaId": h.areaId,
        "goalId": h.goalId,
        "isActive": h.isActive,
        "sortOrder": h.sortOrder,
        "createdAt": h.createdAt.isoformat(),
        "updatedAt": h.updatedAt.isoformat(),
    }


def serialize_habit_log(habit_log: HabitLog) -> dict[str, Any]:
    return {
        "id": habit_log.id,
        "habitName": habit_log.habitName,
        "logDate": habit_log.logDate.isoformat(),
        "date": habit_log.date.isoformat(),
        "completed": habit_log.completed,
        "notes": habit_log.notes,
        "createdAt": habit_log.createdAt.isoformat(),
    }


@router.get("/habits")
async def list_habits(
    _: SignedInAdmin,
    db: DatabaseSession,
    area_id: str | None = None,
    goal_id: str | None = None,
    active_only: bool = True,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    query = (
        select(HabitDefinition)
        .where(*owned(HabitDefinition, scope))
        .order_by(HabitDefinition.sortOrder.asc())
    )
    if area_id:
        query = query.where(HabitDefinition.areaId == area_id)
    if goal_id:
        query = query.where(HabitDefinition.goalId == goal_id)
    if active_only:
        query = query.where(HabitDefinition.isActive.is_(True))
    rows = (await db.execute(query)).scalars().all()
    return [serialize_habit(r) for r in rows]


@router.post("/habits", status_code=201)
async def create_habit(
    payload: HabitCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    existing = (
        await db.execute(
            select(HabitDefinition).where(
                HabitDefinition.name == payload.name,
                *owned(HabitDefinition, scope),
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail=f"Habit '{payload.name}' already exists")
    habit = stamp_scope(
        HabitDefinition(
            name=payload.name,
            description=payload.description,
            targetDays=payload.targetDays,
            cadence=payload.cadence,
            scheduledDays=payload.scheduledDays,
            targetPerWeek=payload.targetPerWeek,
            areaId=payload.areaId,
            goalId=payload.goalId,
        ),
        scope,
    )
    db.add(habit)
    await commit_life_os_write(db, action="Habit")
    await db.refresh(habit)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_habit(habit)


@router.patch("/habits/{habit_id}")
async def update_habit(
    habit_id: str,
    payload: HabitUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    habit = (
        await db.execute(
            select(HabitDefinition).where(
                HabitDefinition.id == habit_id,
                *owned(HabitDefinition, scope),
            )
        )
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(habit, field, val)
    await commit_life_os_write(db, action="Habit")
    await db.refresh(habit)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_habit(habit)


@router.delete("/habits/{habit_id}")
async def delete_habit(
    habit_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    habit = (
        await db.execute(
            select(HabitDefinition).where(
                HabitDefinition.id == habit_id,
                *owned(HabitDefinition, scope),
            )
        )
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    await db.delete(habit)
    await commit_life_os_write(db, action="Habit")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}


@router.post("/habits/{habit_id}/log", status_code=201)
async def log_habit(
    habit_id: str,
    payload: HabitLogCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
    request: Request,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    habit = (
        await db.execute(
            select(HabitDefinition).where(
                HabitDefinition.id == habit_id,
                *owned(HabitDefinition, scope),
            )
        )
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")

    # Use habit_id as authoritative - ignore habitName if provided
    # Default logDate to today in user's timezone (Asia/Kolkata)

    import pytz

    ist = pytz.timezone("Asia/Kolkata")
    today_ist = datetime.now(ist).date()
    log_date = payload.logDate or today_ist

    # Check if log already exists for this habit/date (upsert behavior for toggle)
    existing_log = (
        await db.execute(
            select(HabitLog).where(
                HabitLog.habitName == habit.name,
                HabitLog.logDate == log_date,
                *owned(HabitLog, scope),
            )
        )
    ).scalar_one_or_none()

    if existing_log:
        # Update existing log (toggle off or update notes)
        existing_log.completed = payload.completed
        existing_log.notes = payload.notes
        existing_log.updatedAt = datetime.now(pytz.UTC)
        await commit_life_os_write(db, action="Habit log")
        await db.refresh(existing_log)
        await invalidate_life_os_snapshot_cache(get_redis(request))
        return serialize_habit_log(existing_log)

    log = stamp_scope(
        HabitLog(
            habitName=habit.name,
            logDate=log_date,
            completed=payload.completed,
            notes=payload.notes,
        ),
        scope,
    )
    db.add(log)
    await commit_life_os_write(db, action="Habit log")
    await db.refresh(log)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_habit_log(log)


@router.get("/habits/{habit_id}/logs")
async def get_habit_logs(
    habit_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
    limit: int = Query(default=30, ge=1, le=100),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    habit = (
        await db.execute(
            select(HabitDefinition).where(
                HabitDefinition.id == habit_id,
                *owned(HabitDefinition, scope),
            )
        )
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    rows = (
        (
            await db.execute(
                select(HabitLog)
                .where(HabitLog.habitName == habit.name, *owned(HabitLog, scope))
                .order_by(desc(HabitLog.date))
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_habit_log(r) for r in rows]
