"""
File: life_os.py
Description: Life OS endpoints (Goals, Tasks, Habits, Finance, Schedules, Reminders, Notifications).

Routes:
    - Areas: GET/POST /api/life-os/areas
    - Goals: GET/POST /api/life-os/goals
    - Projects: GET/POST /api/life-os/projects
    - Tasks: GET/POST /api/life-os/tasks
    - Habits: GET/POST /api/life-os/habits
    - Finance: GET/POST /api/life-os/finance/budgets, /entries, /commitments
    - Schedules: GET/POST /api/life-os/schedules
    - Reminders: GET/POST /api/life-os/reminders
    - Notifications: GET/POST /api/life-os/notifications

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisNotification,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.session import get_db_session

router = APIRouter(prefix="/api/life-os", tags=["life-os"])


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------


class AreaCreate(BaseModel):
    slug: str
    name: str
    icon: str = "compass"
    colorToken: str = "gold"
    description: str | None = None
    sortOrder: int = 0


class AreaUpdate(BaseModel):
    name: str | None = None
    icon: str | None = None
    colorToken: str | None = None
    description: str | None = None
    sortOrder: int | None = None
    isArchived: bool | None = None


class GoalCreate(BaseModel):
    title: str
    kind: str
    target: float | None = None
    current: float | None = None
    unit: str | None = None
    note: str | None = None
    horizon: str = "short"
    goalType: str = "numeric"
    status: str = "active"
    targetDate: datetime | None = None
    areaId: str | None = None
    parentGoalId: str | None = None


class GoalUpdate(BaseModel):
    title: str | None = None
    kind: str | None = None
    target: float | None = None
    current: float | None = None
    unit: str | None = None
    note: str | None = None
    horizon: str | None = None
    goalType: str | None = None
    status: str | None = None
    targetDate: datetime | None = None
    areaId: str | None = None
    parentGoalId: str | None = None


class ProjectCreate(BaseModel):
    title: str
    summary: str | None = None
    status: str = "active"
    priority: str = "medium"
    targetDate: datetime | None = None
    areaId: str | None = None
    goalId: str | None = None


class ProjectUpdate(BaseModel):
    title: str | None = None
    summary: str | None = None
    status: str | None = None
    priority: str | None = None
    targetDate: datetime | None = None
    areaId: str | None = None
    goalId: str | None = None


class TaskCreate(BaseModel):
    title: str
    description: str | None = None
    status: str = "pending"
    priority: str = "medium"
    projectTag: str = "personal"
    dueDate: datetime | None = None
    estimatedMinutes: int | None = None
    workspaceProjectId: str | None = None
    goalId: str | None = None


class TaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    status: str | None = None
    priority: str | None = None
    projectTag: str | None = None
    dueDate: datetime | None = None
    estimatedMinutes: int | None = None
    workspaceProjectId: str | None = None
    goalId: str | None = None


class SubtaskCreate(BaseModel):
    title: str
    isCompleted: bool = False
    sortOrder: int = 0


class SubtaskUpdate(BaseModel):
    title: str | None = None
    isCompleted: bool | None = None
    sortOrder: int | None = None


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


# ---------------------------------------------------------------------------
# Helper serialization
# ---------------------------------------------------------------------------


def serialize_area(a: LifeArea) -> dict[str, Any]:
    return {
        "id": a.id,
        "slug": a.slug,
        "name": a.name,
        "icon": a.icon,
        "colorToken": a.colorToken,
        "description": a.description,
        "sortOrder": a.sortOrder,
        "isArchived": a.isArchived,
        "createdAt": a.createdAt.isoformat(),
        "updatedAt": a.updatedAt.isoformat(),
    }


def serialize_goal(g: LifeGoal) -> dict[str, Any]:
    return {
        "id": g.id,
        "title": g.title,
        "kind": g.kind,
        "target": g.target,
        "current": g.current,
        "unit": g.unit,
        "note": g.note,
        "horizon": g.horizon,
        "goalType": g.goalType,
        "status": g.status,
        "targetDate": g.targetDate.isoformat() if g.targetDate else None,
        "areaId": g.areaId,
        "parentGoalId": g.parentGoalId,
        "createdAt": g.createdAt.isoformat(),
        "updatedAt": g.updatedAt.isoformat(),
    }


def serialize_project(p: WorkspaceProject) -> dict[str, Any]:
    return {
        "id": p.id,
        "title": p.title,
        "summary": p.summary,
        "status": p.status,
        "priority": p.priority,
        "targetDate": p.targetDate.isoformat() if p.targetDate else None,
        "areaId": p.areaId,
        "goalId": p.goalId,
        "createdAt": p.createdAt.isoformat(),
        "updatedAt": p.updatedAt.isoformat(),
    }


def serialize_task(t: JarvisTask) -> dict[str, Any]:
    return {
        "id": t.id,
        "title": t.title,
        "description": t.description,
        "status": t.status,
        "priority": t.priority,
        "projectTag": t.projectTag,
        "dueDate": t.dueDate.isoformat() if t.dueDate else None,
        "estimatedMinutes": t.estimatedMinutes,
        "workspaceProjectId": t.workspaceProjectId,
        "goalId": t.goalId,
        "googleTaskId": t.googleTaskId,
        "syncStatus": t.syncStatus,
        "subtasks": [
            {
                "id": s.id,
                "title": s.title,
                "isCompleted": s.isCompleted,
                "sortOrder": s.sortOrder,
            }
            for s in t.subtasks
        ],
        "createdAt": t.createdAt.isoformat(),
        "updatedAt": t.updatedAt.isoformat(),
    }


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


# ---------------------------------------------------------------------------
# Life Areas
# ---------------------------------------------------------------------------


@router.get("/areas")
async def list_areas(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    include_archived: bool = False,
) -> list[dict[str, Any]]:
    query = select(LifeArea)
    if not include_archived:
        query = query.where(LifeArea.isArchived.is_(False))
    query = query.order_by(LifeArea.sortOrder.asc())
    rows = (await db.execute(query)).scalars().all()
    return [serialize_area(r) for r in rows]


@router.post("/areas", status_code=201)
async def create_area(
    payload: AreaCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(LifeArea).where(LifeArea.slug == payload.slug))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Area with slug '{payload.slug}' already exists"
        )
    area = LifeArea(
        slug=payload.slug,
        name=payload.name,
        icon=payload.icon,
        colorToken=payload.colorToken,
        description=payload.description,
        sortOrder=payload.sortOrder,
    )
    db.add(area)
    await db.commit()
    await db.refresh(area)
    return serialize_area(area)


@router.patch("/areas/{area_id}")
async def update_area(
    area_id: str,
    payload: AreaUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    area = (await db.execute(select(LifeArea).where(LifeArea.id == area_id))).scalar_one_or_none()
    if not area:
        raise HTTPException(status_code=404, detail="Area not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(area, field, val)
    await db.commit()
    await db.refresh(area)
    return serialize_area(area)


@router.delete("/areas/{area_id}")
async def delete_area(
    area_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    area = (await db.execute(select(LifeArea).where(LifeArea.id == area_id))).scalar_one_or_none()
    if not area:
        raise HTTPException(status_code=404, detail="Area not found")
    await db.delete(area)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Life Goals
# ---------------------------------------------------------------------------


@router.get("/goals/tree")
async def get_goals_tree(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    horizon: str | None = None,
    area_id: str | None = None,
) -> dict[str, Any]:
    """Return hydrated nested Goals Command tree with rollups, driftDays, projects, tasks & habits."""
    from app.services.life_os_goals import list_goals_tree

    return await list_goals_tree(db, horizon=horizon, area_id=area_id)


@router.get("/goals")
async def list_goals(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    area_id: str | None = None,
    status: str | None = None,
    horizon: str | None = None,
) -> list[dict[str, Any]]:
    query = select(LifeGoal).order_by(LifeGoal.createdAt.desc())
    if area_id:
        query = query.where(LifeGoal.areaId == area_id)
    if status:
        query = query.where(LifeGoal.status == status)
    if horizon:
        query = query.where(LifeGoal.horizon == horizon)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_goal(r) for r in rows]


@router.post("/goals", status_code=201)
async def create_goal(
    payload: GoalCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    goal = LifeGoal(
        title=payload.title,
        kind=payload.kind,
        target=payload.target,
        current=payload.current,
        unit=payload.unit,
        note=payload.note,
        horizon=payload.horizon,
        goalType=payload.goalType,
        status=payload.status,
        targetDate=payload.targetDate,
        areaId=payload.areaId,
        parentGoalId=payload.parentGoalId,
    )
    db.add(goal)
    await db.commit()
    await db.refresh(goal)
    return serialize_goal(goal)


@router.patch("/goals/{goal_id}")
async def update_goal(
    goal_id: str,
    payload: GoalUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    goal = (await db.execute(select(LifeGoal).where(LifeGoal.id == goal_id))).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="Goal not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(goal, field, val)
    await db.commit()
    await db.refresh(goal)
    return serialize_goal(goal)


@router.delete("/goals/{goal_id}")
async def delete_goal(
    goal_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    goal = (await db.execute(select(LifeGoal).where(LifeGoal.id == goal_id))).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="Goal not found")
    await db.delete(goal)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Workspace Projects
# ---------------------------------------------------------------------------


@router.get("/projects")
async def list_projects(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    area_id: str | None = None,
    goal_id: str | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    query = select(WorkspaceProject).order_by(WorkspaceProject.createdAt.desc())
    if area_id:
        query = query.where(WorkspaceProject.areaId == area_id)
    if goal_id:
        query = query.where(WorkspaceProject.goalId == goal_id)
    if status:
        query = query.where(WorkspaceProject.status == status)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_project(r) for r in rows]


@router.post("/projects", status_code=201)
async def create_project(
    payload: ProjectCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    project = WorkspaceProject(
        title=payload.title,
        summary=payload.summary,
        status=payload.status,
        priority=payload.priority,
        targetDate=payload.targetDate,
        areaId=payload.areaId,
        goalId=payload.goalId,
    )
    db.add(project)
    await db.commit()
    await db.refresh(project)
    return serialize_project(project)


@router.patch("/projects/{project_id}")
async def update_project(
    project_id: str,
    payload: ProjectUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    project = (
        await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == project_id))
    ).scalar_one_or_none()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(project, field, val)
    await db.commit()
    await db.refresh(project)
    return serialize_project(project)


@router.delete("/projects/{project_id}")
async def delete_project(
    project_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    project = (
        await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == project_id))
    ).scalar_one_or_none()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    await db.delete(project)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Tasks
# ---------------------------------------------------------------------------


@router.get("/tasks")
async def list_tasks(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    project_id: str | None = None,
    goal_id: str | None = None,
    status: str | None = None,
    due_before: datetime | None = None,
    due_after: datetime | None = None,
    priority: str | None = None,
) -> list[dict[str, Any]]:
    query = (
        select(JarvisTask)
        .options(selectinload(JarvisTask.subtasks))
        .order_by(JarvisTask.priority.asc(), JarvisTask.dueDate.asc(), JarvisTask.createdAt.desc())
    )
    if project_id:
        query = query.where(JarvisTask.workspaceProjectId == project_id)
    if goal_id:
        query = query.where(JarvisTask.goalId == goal_id)
    if status:
        query = query.where(JarvisTask.status == status)
    if due_before:
        query = query.where(JarvisTask.dueDate < due_before)
    if due_after:
        query = query.where(JarvisTask.dueDate > due_after)
    if priority:
        query = query.where(JarvisTask.priority == priority)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_task(r) for r in rows]


@router.post("/tasks", status_code=201)
async def create_task(
    payload: TaskCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    task = JarvisTask(
        title=payload.title,
        description=payload.description,
        status=payload.status,
        priority=payload.priority,
        projectTag=payload.projectTag,
        dueDate=payload.dueDate,
        estimatedMinutes=payload.estimatedMinutes,
        workspaceProjectId=payload.workspaceProjectId,
        goalId=payload.goalId,
    )
    db.add(task)
    await db.commit()
    await db.refresh(task, attribute_names=["subtasks"])
    return serialize_task(task)


@router.patch("/tasks/{task_id}")
async def update_task(
    task_id: str,
    payload: TaskUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    task = (
        await db.execute(
            select(JarvisTask)
            .options(selectinload(JarvisTask.subtasks))
            .where(JarvisTask.id == task_id)
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(task, field, val)
    await db.commit()
    await db.refresh(task, attribute_names=["subtasks"])
    return serialize_task(task)


@router.delete("/tasks/{task_id}")
async def delete_task(
    task_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    task = (
        await db.execute(select(JarvisTask).where(JarvisTask.id == task_id))
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    await db.delete(task)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Subtasks
# ---------------------------------------------------------------------------


@router.post("/tasks/{task_id}/subtasks", status_code=201)
async def create_subtask(
    task_id: str,
    payload: SubtaskCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    task = (
        await db.execute(select(JarvisTask).where(JarvisTask.id == task_id))
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    max_order = (
        await db.execute(
            select(func.max(TaskSubtask.sortOrder)).where(TaskSubtask.taskId == task_id)
        )
    ).scalar_one() or 0
    subtask = TaskSubtask(
        taskId=task_id,
        title=payload.title,
        isCompleted=payload.isCompleted,
        sortOrder=payload.sortOrder if payload.sortOrder is not None else max_order + 1,
    )
    db.add(subtask)
    await db.commit()
    await db.refresh(subtask)
    return {
        "id": subtask.id,
        "title": subtask.title,
        "isCompleted": subtask.isCompleted,
        "sortOrder": subtask.sortOrder,
    }


@router.patch("/subtasks/{subtask_id}")
async def update_subtask(
    subtask_id: str,
    payload: SubtaskUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    subtask = (
        await db.execute(select(TaskSubtask).where(TaskSubtask.id == subtask_id))
    ).scalar_one_or_none()
    if not subtask:
        raise HTTPException(status_code=404, detail="Subtask not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(subtask, field, val)
    await db.commit()
    await db.refresh(subtask)
    return {
        "id": subtask.id,
        "title": subtask.title,
        "isCompleted": subtask.isCompleted,
        "sortOrder": subtask.sortOrder,
    }


@router.delete("/subtasks/{subtask_id}")
async def delete_subtask(
    subtask_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    subtask = (
        await db.execute(select(TaskSubtask).where(TaskSubtask.id == subtask_id))
    ).scalar_one_or_none()
    if not subtask:
        raise HTTPException(status_code=404, detail="Subtask not found")
    await db.delete(subtask)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Habits
# ---------------------------------------------------------------------------


@router.get("/habits")
async def list_habits(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    area_id: str | None = None,
    goal_id: str | None = None,
    active_only: bool = True,
) -> list[dict[str, Any]]:
    query = select(HabitDefinition).order_by(HabitDefinition.sortOrder.asc())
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.name == payload.name))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail=f"Habit '{payload.name}' already exists")
    habit = HabitDefinition(
        name=payload.name,
        description=payload.description,
        targetDays=payload.targetDays,
        cadence=payload.cadence,
        scheduledDays=payload.scheduledDays,
        targetPerWeek=payload.targetPerWeek,
        areaId=payload.areaId,
        goalId=payload.goalId,
    )
    db.add(habit)
    await db.commit()
    await db.refresh(habit)
    return serialize_habit(habit)


@router.patch("/habits/{habit_id}")
async def update_habit(
    habit_id: str,
    payload: HabitUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(habit, field, val)
    await db.commit()
    await db.refresh(habit)
    return serialize_habit(habit)


@router.delete("/habits/{habit_id}")
async def delete_habit(
    habit_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    await db.delete(habit)
    await db.commit()
    return {"success": True}


@router.post("/habits/{habit_id}/log", status_code=201)
async def log_habit(
    habit_id: str,
    payload: HabitLogCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")

    # Use habit_id as authoritative - ignore habitName if provided
    # Default logDate to today in user's timezone (Asia/Kolkata)
    from datetime import datetime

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
            )
        )
    ).scalar_one_or_none()

    if existing_log:
        # Update existing log (toggle off or update notes)
        existing_log.completed = payload.completed
        existing_log.notes = payload.notes
        existing_log.updatedAt = datetime.now(pytz.UTC)
        await db.commit()
        await db.refresh(existing_log)
        return serialize_habit_log(existing_log)

    log = HabitLog(
        habitName=habit.name,
        logDate=log_date,
        completed=payload.completed,
        notes=payload.notes,
    )
    db.add(log)
    await db.commit()
    await db.refresh(log)
    return serialize_habit_log(log)


@router.get("/habits/{habit_id}/logs")
async def get_habit_logs(
    habit_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=30, ge=1, le=100),
) -> list[dict[str, Any]]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if not habit:
        raise HTTPException(status_code=404, detail="Habit not found")
    rows = (
        (
            await db.execute(
                select(HabitLog)
                .where(HabitLog.habitName == habit.name)
                .order_by(desc(HabitLog.date))
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_habit_log(r) for r in rows]


# ---------------------------------------------------------------------------
# Finance
# ---------------------------------------------------------------------------


@router.get("/finance/budgets")
async def list_budgets(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    commitment = (
        await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    ).scalar_one_or_none()
    if not commitment:
        raise HTTPException(status_code=404, detail="Commitment not found")
    await db.delete(commitment)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Schedules
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# Reminders
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------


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
