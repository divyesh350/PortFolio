"""Life_os tasks."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.life_os import (
    JarvisTask,
    TaskSubtask,
)
from app.db.session import get_db_session

router = APIRouter()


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
