"""Life_os schedules."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.life_os import (
    JarvisNotification,
    Reminder,
    ScheduleWindow,
)
from app.db.session import get_db_session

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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    active_only: bool = True,
) -> list[dict[str, Any]]:
    query = select(ScheduleWindow)
    if active_only:
        query = query.where(ScheduleWindow.isActive.is_(True))
    query = query.order_by(ScheduleWindow.createdAt.desc())
    rows = (await db.execute(query)).scalars().all()
    return [serialize_schedule(r) for r in rows]


@router.post("/schedules", status_code=201)
async def create_schedule(
    payload: ScheduleCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(ScheduleWindow).where(ScheduleWindow.name == payload.name))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail=f"Schedule '{payload.name}' already exists")
    schedule = ScheduleWindow(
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
    )
    db.add(schedule)
    await db.commit()
    await db.refresh(schedule)
    return serialize_schedule(schedule)


@router.patch("/schedules/{schedule_id}")
async def update_schedule(
    schedule_id: str,
    payload: ScheduleUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    schedule = (
        await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == schedule_id))
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(schedule, field, val)
    await db.commit()
    await db.refresh(schedule)
    return serialize_schedule(schedule)


@router.delete("/schedules/{schedule_id}")
async def delete_schedule(
    schedule_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    schedule = (
        await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == schedule_id))
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    await db.delete(schedule)
    await db.commit()
    return {"success": True}


@router.post("/schedules/{schedule_id}/run")
async def trigger_schedule_now(
    schedule_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Trigger a `ScheduleWindow` immediately with live Neural Core telemetry."""
    from app.services.orchestrator import run_schedule_window

    schedule = (
        await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == schedule_id))
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    return await run_schedule_window(db, getattr(request.app.state, "redis", None), schedule)


@router.get("/reminders")
async def list_reminders(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    completed: bool | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = select(Reminder).order_by(Reminder.dueAt.asc()).limit(limit)
    if completed is not None:
        query = query.where(Reminder.isCompleted == completed)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_reminder(r) for r in rows]


@router.post("/reminders", status_code=201)
async def create_reminder(
    payload: ReminderCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    reminder = Reminder(
        title=payload.title,
        message=payload.message,
        dueAt=payload.dueAt,
        recurrence=payload.recurrence,
        rationale=payload.rationale,
        category=payload.category,
        relatedTaskId=payload.relatedTaskId,
        relatedHabitName=payload.relatedHabitName,
    )
    db.add(reminder)
    await db.commit()
    await db.refresh(reminder)
    return serialize_reminder(reminder)


@router.patch("/reminders/{reminder_id}")
async def update_reminder(
    reminder_id: str,
    payload: ReminderUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    reminder = (
        await db.execute(select(Reminder).where(Reminder.id == reminder_id))
    ).scalar_one_or_none()
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(reminder, field, val)
    await db.commit()
    await db.refresh(reminder)
    return serialize_reminder(reminder)


@router.delete("/reminders/{reminder_id}")
async def delete_reminder(
    reminder_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    reminder = (
        await db.execute(select(Reminder).where(Reminder.id == reminder_id))
    ).scalar_one_or_none()
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    await db.delete(reminder)
    await db.commit()
    return {"success": True}


@router.get("/notifications")
async def list_notifications(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(JarvisNotification).order_by(desc(JarvisNotification.createdAt)).limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_notification(r) for r in rows]


@router.post("/notifications", status_code=201)
async def create_notification(
    payload: NotificationCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(
            select(JarvisNotification).where(JarvisNotification.dedupeKey == payload.dedupeKey)
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail="Notification with this dedupeKey already exists"
        )
    notification = JarvisNotification(
        dedupeKey=payload.dedupeKey,
        kind=payload.kind,
        title=payload.title,
        body=payload.body,
        priority=payload.priority,
        actionHref=payload.actionHref,
        sourceType=payload.sourceType,
        sourceId=payload.sourceId,
        aiGenerated=payload.aiGenerated,
    )
    db.add(notification)
    await db.commit()
    await db.refresh(notification)
    return serialize_notification(notification)


@router.post("/notifications/{notification_id}/dismiss")
async def dismiss_notification(
    notification_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    notification = (
        await db.execute(select(JarvisNotification).where(JarvisNotification.id == notification_id))
    ).scalar_one_or_none()
    if not notification:
        raise HTTPException(status_code=404, detail="Notification not found")
    notification.webDismissedAt = datetime.now()
    await db.commit()
    return {"success": True}
