"""Life OS schedules."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.api.life_os_routes.errors import commit_life_os_write
from app.core.utils import get_redis, owned, resolve_account_scope, stamp_scope
from app.db.models.life_os import (
    JarvisNotification,
    Reminder,
    ScheduleWindow,
)
from app.services.life_os_crud import invalidate_life_os_snapshot_cache

router = APIRouter()


class ScheduleCreate(BaseModel):
    name: str
    kind: str
    weekdays: list[str]
    startTime: str
    endTime: str | None = None
    isActive: bool = True
    isPaused: bool = False
    voiceBriefing: bool = False
    rationale: str | None = None
    skillSlug: str | None = None
    skillEffort: str | None = None


class ScheduleUpdate(BaseModel):
    name: str | None = None
    kind: str | None = None
    weekdays: list[str] | None = None
    startTime: str | None = None
    endTime: str | None = None
    isActive: bool | None = None
    isPaused: bool | None = None
    voiceBriefing: bool | None = None
    rationale: str | None = None
    skillSlug: str | None = None
    skillEffort: str | None = None


class ReminderCreate(BaseModel):
    title: str
    message: str | None = None
    dueAt: datetime
    recurrence: str = "once"
    rationale: str | None = None
    category: str = "general"
    relatedTaskId: str | None = None
    relatedHabitName: str | None = None


class ReminderUpdate(BaseModel):
    title: str | None = None
    message: str | None = None
    dueAt: datetime | None = None
    recurrence: str | None = None
    isCompleted: bool | None = None
    isPaused: bool | None = None
    rationale: str | None = None
    category: str | None = None


class NotificationCreate(BaseModel):
    dedupeKey: str
    kind: str
    title: str
    body: str
    priority: str = "normal"
    actionHref: str | None = None
    sourceType: str | None = None
    sourceId: str | None = None
    aiGenerated: bool = False


def serialize_schedule(s: ScheduleWindow) -> dict[str, Any]:
    return {
        "id": s.id,
        "name": s.name,
        "kind": s.kind,
        "weekdays": s.weekdays,
        "startTime": s.startTime,
        "endTime": s.endTime,
        "isActive": s.isActive,
        "isPaused": s.isPaused,
        "voiceBriefing": s.voiceBriefing,
        "rationale": s.rationale,
        "skillSlug": s.skillSlug,
        "skillEffort": s.skillEffort,
        "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
        "lastRunStatus": s.lastRunStatus,
        "createdAt": s.createdAt.isoformat(),
        "updatedAt": s.updatedAt.isoformat(),
    }


def serialize_reminder(r: Reminder) -> dict[str, Any]:
    return {
        "id": r.id,
        "title": r.title,
        "message": r.message,
        "dueAt": r.dueAt.isoformat(),
        "recurrence": r.recurrence,
        "isCompleted": r.isCompleted,
        "isPaused": r.isPaused,
        "rationale": r.rationale,
        "category": r.category,
        "relatedTaskId": r.relatedTaskId,
        "relatedHabitName": r.relatedHabitName,
        "lastDispatchedAt": r.lastDispatchedAt.isoformat() if r.lastDispatchedAt else None,
        "createdAt": r.createdAt.isoformat(),
        "updatedAt": r.updatedAt.isoformat(),
    }


def serialize_notification(n: JarvisNotification) -> dict[str, Any]:
    return {
        "id": n.id,
        "dedupeKey": n.dedupeKey,
        "kind": n.kind,
        "title": n.title,
        "body": n.body,
        "priority": n.priority,
        "actionHref": n.actionHref,
        "sourceType": n.sourceType,
        "sourceId": n.sourceId,
        "aiGenerated": n.aiGenerated,
        "webReadAt": n.webReadAt.isoformat() if n.webReadAt else None,
        "webDismissedAt": n.webDismissedAt.isoformat() if n.webDismissedAt else None,
        "telegramSentAt": n.telegramSentAt.isoformat() if n.telegramSentAt else None,
        "telegramError": n.telegramError,
        "metadataJson": n.metadataJson,
        "createdAt": n.createdAt.isoformat(),
    }


@router.get("/schedules")
async def list_schedules(
    _: SignedInAdmin,
    db: DatabaseSession,
    active_only: bool = True,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    query = select(ScheduleWindow).where(*owned(ScheduleWindow, scope))
    if active_only:
        query = query.where(ScheduleWindow.isActive.is_(True))
    query = query.order_by(ScheduleWindow.createdAt.desc())
    rows = (await db.execute(query)).scalars().all()
    return [serialize_schedule(r) for r in rows]


@router.post("/schedules", status_code=201)
async def create_schedule(
    payload: ScheduleCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    existing = (
        await db.execute(
            select(ScheduleWindow).where(
                ScheduleWindow.name == payload.name,
                *owned(ScheduleWindow, scope),
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail=f"Schedule '{payload.name}' already exists")
    schedule = stamp_scope(
        ScheduleWindow(
            name=payload.name,
            kind=payload.kind,
            weekdays=payload.weekdays,
            startTime=payload.startTime,
            endTime=payload.endTime,
            isActive=payload.isActive,
            isPaused=payload.isPaused,
            voiceBriefing=payload.voiceBriefing,
            rationale=payload.rationale,
            skillSlug=payload.skillSlug,
            skillEffort=payload.skillEffort,
        ),
        scope,
    )
    db.add(schedule)
    await commit_life_os_write(db, action="Schedule")
    await db.refresh(schedule)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_schedule(schedule)


@router.patch("/schedules/{schedule_id}")
async def update_schedule(
    schedule_id: str,
    payload: ScheduleUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    schedule = (
        await db.execute(
            select(ScheduleWindow).where(
                ScheduleWindow.id == schedule_id,
                *owned(ScheduleWindow, scope),
            )
        )
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(schedule, field, val)
    await commit_life_os_write(db, action="Schedule")
    await db.refresh(schedule)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_schedule(schedule)


@router.delete("/schedules/{schedule_id}")
async def delete_schedule(
    schedule_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    schedule = (
        await db.execute(
            select(ScheduleWindow).where(
                ScheduleWindow.id == schedule_id,
                *owned(ScheduleWindow, scope),
            )
        )
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    await db.delete(schedule)
    await commit_life_os_write(db, action="Schedule")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}


@router.post("/schedules/{schedule_id}/run")
async def trigger_schedule_now(
    schedule_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Trigger a `ScheduleWindow` immediately with live Neural Core telemetry."""
    from app.services.orchestrator import run_schedule_window

    scope = resolve_account_scope()
    schedule = (
        await db.execute(
            select(ScheduleWindow).where(
                ScheduleWindow.id == schedule_id,
                *owned(ScheduleWindow, scope),
            )
        )
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    return await run_schedule_window(db, get_redis(request), schedule)


@router.get("/reminders")
async def list_reminders(
    _: SignedInAdmin,
    db: DatabaseSession,
    completed: bool | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    query = (
        select(Reminder).where(*owned(Reminder, scope)).order_by(Reminder.dueAt.asc()).limit(limit)
    )
    if completed is not None:
        query = query.where(Reminder.isCompleted == completed)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_reminder(r) for r in rows]


@router.post("/reminders", status_code=201)
async def create_reminder(
    payload: ReminderCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    reminder = stamp_scope(
        Reminder(
            title=payload.title,
            message=payload.message,
            dueAt=payload.dueAt,
            recurrence=payload.recurrence,
            rationale=payload.rationale,
            category=payload.category,
            relatedTaskId=payload.relatedTaskId,
            relatedHabitName=payload.relatedHabitName,
        ),
        scope,
    )
    db.add(reminder)
    await commit_life_os_write(db, action="Reminder")
    await db.refresh(reminder)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_reminder(reminder)


@router.patch("/reminders/{reminder_id}")
async def update_reminder(
    reminder_id: str,
    payload: ReminderUpdate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    reminder = (
        await db.execute(
            select(Reminder).where(Reminder.id == reminder_id, *owned(Reminder, scope))
        )
    ).scalar_one_or_none()
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(reminder, field, val)
    await commit_life_os_write(db, action="Reminder")
    await db.refresh(reminder)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_reminder(reminder)


@router.delete("/reminders/{reminder_id}")
async def delete_reminder(
    reminder_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope()
    reminder = (
        await db.execute(
            select(Reminder).where(Reminder.id == reminder_id, *owned(Reminder, scope))
        )
    ).scalar_one_or_none()
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    await db.delete(reminder)
    await commit_life_os_write(db, action="Reminder")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}


@router.get("/notifications")
async def list_notifications(
    _: SignedInAdmin,
    db: DatabaseSession,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(JarvisNotification)
                .where(*owned(JarvisNotification, scope))
                .order_by(desc(JarvisNotification.createdAt))
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_notification(r) for r in rows]


@router.post("/notifications", status_code=201)
async def create_notification(
    payload: NotificationCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    existing = (
        await db.execute(
            select(JarvisNotification).where(
                JarvisNotification.dedupeKey == payload.dedupeKey,
                *owned(JarvisNotification, scope),
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail="Notification with this dedupeKey already exists"
        )
    notification = stamp_scope(
        JarvisNotification(
            dedupeKey=payload.dedupeKey,
            kind=payload.kind,
            title=payload.title,
            body=payload.body,
            priority=payload.priority,
            actionHref=payload.actionHref,
            sourceType=payload.sourceType,
            sourceId=payload.sourceId,
            aiGenerated=payload.aiGenerated,
        ),
        scope,
    )
    db.add(notification)
    await commit_life_os_write(db, action="Notification")
    await db.refresh(notification)
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return serialize_notification(notification)


@router.post("/notifications/{notification_id}/dismiss")
async def dismiss_notification(
    notification_id: str,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    notification = (
        await db.execute(
            select(JarvisNotification).where(
                JarvisNotification.id == notification_id,
                *owned(JarvisNotification, scope),
            )
        )
    ).scalar_one_or_none()
    if not notification:
        raise HTTPException(status_code=404, detail="Notification not found")
    notification.webDismissedAt = datetime.now()
    await commit_life_os_write(db, action="Notification")
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return {"success": True}
