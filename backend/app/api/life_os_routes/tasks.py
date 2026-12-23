"""Life OS tasks."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from graphlib import CycleError, TopologicalSorter
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, owned, resolve_account_scope
from app.db.models.life_os import (
    JarvisTask,
    LifeGoal,
    TaskDependency,
    TaskSubtask,
    WorkspaceProject,
)
from app.services.life_os_crud import invalidate_life_os_snapshot_cache

router = APIRouter()


class TaskCreate(BaseModel):
    title: str
    description: str | None = None
    status: str = "pending"
    priority: str = "medium"
    projectTag: str = "personal"
    dueDate: datetime | None = None
    startAt: AwareDatetime | None = None
    estimatedMinutes: int | None = Field(None, ge=1, le=525600)
    workspaceProjectId: str | None = None
    goalId: str | None = None


class TaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    status: str | None = None
    priority: str | None = None
    projectTag: str | None = None
    dueDate: datetime | None = None
    startAt: AwareDatetime | None = None
    estimatedMinutes: int | None = Field(None, ge=1, le=525600)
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
        "startAt": t.startAt,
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


@router.get("/tasks")
async def list_tasks(
    _: SignedInAdmin,
    db: DatabaseSession,
    project_id: str | None = None,
    goal_id: str | None = None,
    status: str | None = None,
    due_before: datetime | None = None,
    due_after: datetime | None = None,
    priority: str | None = None,
) -> list[dict[str, Any]]:
    query = (
        select(JarvisTask)
        .where(*owned(JarvisTask))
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
    deps = await dependencies(db)
    return [{**serialize_task(r), "dependsOn": sorted(deps.get(r.id, set()))} for r in rows]


@router.post("/tasks", status_code=201)
async def create_task(
    payload: TaskCreate,
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope()
    await validate_links(db, payload)
    task = JarvisTask(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        startAt=payload.startAt,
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
    try:
        await db.flush()
        await db.refresh(task)
        response = serialize_task(task)
    except SQLAlchemyError as exc:
        await db.rollback()
        code = getattr(getattr(exc, "orig", None), "sqlstate", None)
        if code in ("42703", "42P01"):
            raise HTTPException(
                503, "Task schema is out of date. Check database migrations through 0024."
            ) from exc
        if code in ("23503", "23514", "23502", "22007", "22008"):
            raise HTTPException(422, "Check the task fields and linked project or goal.") from exc
        raise HTTPException(503, "Task could not be saved. Database write failed.") from exc
    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise HTTPException(
            503, "Could not confirm task creation. Refresh the list before retrying."
        ) from exc
    await invalidate_life_os_snapshot_cache(get_redis(request))
    return response


@router.patch("/tasks/{task_id}")
async def update_task(
    task_id: str,
    payload: TaskUpdate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    task = (
        await db.execute(
            select(JarvisTask)
            .options(selectinload(JarvisTask.subtasks))
            .where(*owned(JarvisTask), JarvisTask.id == task_id)
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    await validate_links(db, payload)
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(task, field, val)
    await db.commit()
    await db.refresh(task, attribute_names=["subtasks"])
    return serialize_task(task)


@router.delete("/tasks/{task_id}")
async def delete_task(
    task_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    task = (
        await db.execute(select(JarvisTask).where(*owned(JarvisTask), JarvisTask.id == task_id))
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    await db.delete(task)
    await db.commit()
    return {"success": True}


@router.post("/tasks/{task_id}/subtasks", status_code=201)
async def create_subtask(
    task_id: str,
    payload: SubtaskCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    task = (
        await db.execute(select(JarvisTask).where(*owned(JarvisTask), JarvisTask.id == task_id))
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
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    subtask = (
        await db.execute(
            select(TaskSubtask)
            .join(JarvisTask)
            .where(*owned(JarvisTask), TaskSubtask.id == subtask_id)
        )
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
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    subtask = (
        await db.execute(
            select(TaskSubtask)
            .join(JarvisTask)
            .where(*owned(JarvisTask), TaskSubtask.id == subtask_id)
        )
    ).scalar_one_or_none()
    if not subtask:
        raise HTTPException(status_code=404, detail="Subtask not found")
    await db.delete(subtask)
    await db.commit()
    return {"success": True}


async def validate_links(db, payload):
    for model, key in ((WorkspaceProject, payload.workspaceProjectId), (LifeGoal, payload.goalId)):
        if key is not None and not await db.scalar(
            select(model.id).where(*owned(model), model.id == key)
        ):
            raise HTTPException(422, "Invalid project or goal")


async def dependencies(db):
    scope = resolve_account_scope()
    deps: dict[str, set[str]] = {}
    for edge in await db.scalars(
        select(TaskDependency).where(
            TaskDependency.tenantId == scope.tenant_id, TaskDependency.ownerId == scope.owner_id
        )
    ):
        deps.setdefault(edge.taskId, set()).add(edge.dependsOnId)
    return deps


class Dependencies(BaseModel):
    ids: list[str] = Field(max_length=100)


@router.put("/tasks/{task_id}/dependencies")
async def replace_dependencies(
    task_id: str, payload: Dependencies, _: SignedInAdmin, db: DatabaseSession
):
    scope = resolve_account_scope()
    # Serialize edits within one account before reading its dependency graph.
    ids = set(
        await db.scalars(
            select(JarvisTask.id)
            .where(*owned(JarvisTask))
            .order_by(JarvisTask.id)
            .with_for_update()
        )
    )
    if task_id not in ids or not set(payload.ids) <= ids:
        raise HTTPException(404, "Task not found")
    deps = await dependencies(db)
    deps[task_id] = set(payload.ids)
    try:
        TopologicalSorter(deps).prepare()
    except CycleError as exc:
        raise HTTPException(409, "Dependencies must not form a cycle") from exc
    await db.execute(
        delete(TaskDependency).where(
            TaskDependency.tenantId == scope.tenant_id,
            TaskDependency.ownerId == scope.owner_id,
            TaskDependency.taskId == task_id,
        )
    )
    for key in deps[task_id]:
        db.add(
            TaskDependency(
                tenantId=scope.tenant_id, ownerId=scope.owner_id, taskId=task_id, dependsOnId=key
            )
        )
    await db.commit()
    return {"dependsOn": sorted(deps[task_id])}


class Capacity(BaseModel):
    start: date
    end: date
    daily: int = Field(ge=1, le=1440)
    blocked: set[date] = Field(default_factory=set, max_length=730)


def capacity_plan(tasks, deps, capacity: Capacity):
    days = (capacity.end - capacity.start).days + 1
    if not 1 <= days <= 730:
        raise HTTPException(422, "Select 1 to 730 days.")
    pending = {t.id: t for t in tasks if t.status != "completed"}
    order = TopologicalSorter(
        {k: sorted(deps.get(k, set()) & pending.keys()) for k in pending}
    ).static_order()
    available = {
        capacity.start + timedelta(days=i): capacity.daily
        for i in range(days)
        if capacity.start + timedelta(days=i) not in capacity.blocked
    }
    total = sum(available.values())
    plan = []
    finish = {}
    unscheduled = []
    for key in order:
        task = pending[key]
        need = task.estimatedMinutes
        prerequisites = deps.get(key, set()) & pending.keys()
        if not need or need < 1 or not prerequisites <= finish.keys():
            unscheduled.append(
                {"id": key, "reason": "Missing estimate" if not need or need < 1 else "Blocked"}
            )
            continue
        earliest = max(
            [
                task.startAt.date() if task.startAt else capacity.start,
                *(finish[k] for k in prerequisites),
            ]
        )
        for day, left in available.items():
            if not left or day < earliest:
                continue
            used = min(need, left)
            plan.append({"id": key, "day": day, "minutes": used})
            need -= used
            available[day] -= used
            if not need:
                finish[key] = day
                break
        if need:
            unscheduled.append({"id": key, "reason": f"{need} minutes over capacity"})
    return {
        "capacity": total,
        "estimated": sum(max(0, t.estimatedMinutes or 0) for t in pending.values()),
        "plan": sorted(plan, key=lambda row: row["day"]),
        "unscheduled": unscheduled,
    }


@router.post("/tasks/plan")
async def preview_plan(payload: Capacity, _: SignedInAdmin, db: DatabaseSession):
    tasks = (
        await db.scalars(
            select(JarvisTask)
            .where(*owned(JarvisTask))
            .order_by(JarvisTask.dueDate.asc().nullslast(), JarvisTask.id)
        )
    ).all()
    return capacity_plan(tasks, await dependencies(db), payload)
