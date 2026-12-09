"""
File: life_os.py
Description: Life OS, Money OS, StateSnapshot, and Quick Action API endpoints.

Responsibilities:
    - Serve `/api/admin/state/snapshot` and canonical `StateSummaryPayload` on `/api/admin/state/summary`.
    - Provide CRUD for Areas, Goals (+ decompose), WorkspaceProjects, Tasks, Subtasks, Habits (+ log).
    - Provide Money OS snapshot, Budgets, Recurring Commitments (+ pay), and Finance Entries (+ void).
    - Provide `/api/jarvis/actions/quick` (`ok: true`) for interactive Web/Telegram ActionChips.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import contextlib
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.session import get_db_session
from app.google_workspace.tasks_sync import enqueue_google_task_delete, enqueue_google_task_push
from app.services.approval_engine import APPROVAL_EVENTS_CHANNEL, decide_approval
from app.services.life_os_goals import list_goals_tree
from app.services.state_snapshot import (
    IST,
    get_authoritative_state_snapshot,
    get_ist_today_date,
    get_state_summary,
    get_ui_state_summary,
    invalidate_state_snapshot,
)

router = APIRouter(tags=["life-os"])


def _norm_status(status_val: str) -> str:
    return "todo" if status_val == "pending" else status_val


def _serialize_task(t: JarvisTask) -> dict[str, Any]:
    return {
        "id": t.id,
        "title": t.title,
        "description": t.description,
        "status": _norm_status(t.status),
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
            for s in sorted(t.subtasks, key=lambda x: x.sortOrder)
        ],
        "createdAt": t.createdAt.isoformat(),
        "updatedAt": t.updatedAt.isoformat(),
    }


def _parse_iso_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# StateSnapshot & StateSummary
# ---------------------------------------------------------------------------


@router.get("/api/admin/state/snapshot")
async def get_state_snapshot_route(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    refresh: str | None = Query(default=None),
) -> JSONResponse:
    snapshot = await get_authoritative_state_snapshot(
        db,
        get_redis(request),
        force_refresh=(refresh == "1"),
    )
    return JSONResponse(content=snapshot, headers={"Cache-Control": "no-store"})


@router.get("/api/admin/state/summary")
async def get_state_summary_route(
    request: Request,
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    includeHealth: str | None = Query(default=None),
    includeSetup: str | None = Query(default=None),
) -> JSONResponse:
    summary = await get_ui_state_summary(
        db,
        include_health=(includeHealth != "false"),
        include_setup=(includeSetup != "false"),
        redis_client=get_redis(request),
        user_name=admin.name,
    )
    return JSONResponse(content=summary, headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------
# Areas
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/areas")
async def list_areas(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (await db.execute(select(LifeArea).order_by(LifeArea.sortOrder.asc()))).scalars().all()
    return {
        "areas": [
            {
                "id": a.id,
                "slug": a.slug,
                "name": a.name,
                "icon": a.icon,
                "colorToken": a.colorToken,
                "description": a.description,
                "sortOrder": a.sortOrder,
                "isArchived": a.isArchived,
            }
            for a in rows
        ]
    }


class AreaPayload(BaseModel):
    slug: str | None = None
    name: str = Field(min_length=1, max_length=120)
    icon: str = "compass"
    colorToken: str = "gold"
    description: str | None = None
    sortOrder: int = 0


@router.post("/api/admin/life-os/areas", status_code=201)
async def create_area(
    payload: AreaPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    slug = (payload.slug or payload.name).strip().lower().replace(" ", "-")
    area = LifeArea(
        slug=slug,
        name=payload.name.strip(),
        icon=payload.icon,
        colorToken=payload.colorToken,
        description=payload.description,
        sortOrder=payload.sortOrder,
    )
    db.add(area)
    await db.commit()
    await db.refresh(area)
    await invalidate_state_snapshot(get_redis(request))
    return {"area": {"id": area.id, "slug": area.slug, "name": area.name}}


@router.patch("/api/admin/life-os/areas/{area_id}")
async def update_area(
    area_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    area = (await db.execute(select(LifeArea).where(LifeArea.id == area_id))).scalar_one_or_none()
    if area is None:
        raise HTTPException(status_code=404, detail="Area not found")
    for k in ("name", "icon", "colorToken", "description", "sortOrder", "isArchived"):
        if k in body:
            setattr(area, k, body[k])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True, "id": area.id}


@router.delete("/api/admin/life-os/areas/{area_id}")
async def delete_area(
    area_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(LifeArea).where(LifeArea.id == area_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


# ---------------------------------------------------------------------------
# Goals
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/goals")
async def list_goals(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    horizon: str | None = Query(default=None),
    areaId: str | None = Query(default=None),
) -> JSONResponse:
    tree = await list_goals_tree(db, horizon=horizon, area_id=areaId)
    return JSONResponse(content=tree, headers={"Cache-Control": "no-store"})


@router.post("/api/admin/life-os/goals", status_code=201)
async def create_goal(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    title = str(body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Goal title is required.")
    goal = LifeGoal(
        title=title,
        kind=str(body.get("kind") or "general"),
        target=body.get("target"),
        current=body.get("current"),
        unit=body.get("unit"),
        note=body.get("note"),
        horizon=str(body.get("horizon") or "short"),
        goalType=str(body.get("goalType") or "numeric"),
        status=str(body.get("status") or "active"),
        targetDate=_parse_iso_dt(body.get("targetDate")),
        areaId=body.get("areaId"),
        parentGoalId=body.get("parentGoalId"),
    )
    db.add(goal)
    await db.commit()
    await db.refresh(goal)
    await invalidate_state_snapshot(get_redis(request))
    return {"goal": {"id": goal.id, "title": goal.title, "status": goal.status}}


@router.patch("/api/admin/life-os/goals/{goal_id}")
async def update_goal(
    goal_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    goal = (await db.execute(select(LifeGoal).where(LifeGoal.id == goal_id))).scalar_one_or_none()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")
    for k in (
        "title",
        "kind",
        "target",
        "current",
        "unit",
        "note",
        "horizon",
        "goalType",
        "status",
        "areaId",
        "parentGoalId",
    ):
        if k in body:
            setattr(goal, k, body[k])
    if "targetDate" in body:
        goal.targetDate = _parse_iso_dt(body["targetDate"])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True, "id": goal.id}


@router.delete("/api/admin/life-os/goals/{goal_id}")
async def delete_goal(
    goal_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(LifeGoal).where(LifeGoal.id == goal_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.post("/api/admin/life-os/goals/{goal_id}/decompose")
async def decompose_goal(
    goal_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    goal = (await db.execute(select(LifeGoal).where(LifeGoal.id == goal_id))).scalar_one_or_none()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")
    project = WorkspaceProject(
        title=str(body.get("projectTitle") or f"{goal.title} — Execution"),
        summary=goal.note,
        goalId=goal.id,
        areaId=goal.areaId,
    )
    db.add(project)
    await db.flush()
    created_tasks = []
    for title in body.get("tasks") or [f"Define milestones for {goal.title}"]:
        task = JarvisTask(
            title=str(title),
            status="todo",
            workspaceProjectId=project.id,
            goalId=goal.id,
        )
        db.add(task)
        created_tasks.append(task)
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {
        "queued": True,
        "summary": f"Created project '{project.title}' with {len(created_tasks)} task(s).",
        "projectId": project.id,
        "taskCount": len(created_tasks),
    }


# ---------------------------------------------------------------------------
# Workspace Projects
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/projects")
async def list_workspace_projects(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (await db.execute(select(WorkspaceProject).order_by(WorkspaceProject.createdAt.desc())))
        .scalars()
        .all()
    )
    return {
        "projects": [
            {
                "id": p.id,
                "title": p.title,
                "summary": p.summary,
                "status": p.status,
                "priority": p.priority,
                "targetDate": p.targetDate.isoformat() if p.targetDate else None,
                "areaId": p.areaId,
                "goalId": p.goalId,
            }
            for p in rows
        ]
    }


@router.post("/api/admin/life-os/projects", status_code=201)
async def create_workspace_project(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    title = str(body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Project title is required.")
    proj = WorkspaceProject(
        title=title,
        summary=body.get("summary"),
        status=str(body.get("status") or "active"),
        priority=str(body.get("priority") or "medium"),
        targetDate=_parse_iso_dt(body.get("targetDate")),
        areaId=body.get("areaId"),
        goalId=body.get("goalId"),
    )
    db.add(proj)
    await db.commit()
    await db.refresh(proj)
    await invalidate_state_snapshot(get_redis(request))
    return {"project": {"id": proj.id, "title": proj.title, "status": proj.status}}


@router.patch("/api/admin/life-os/projects/{project_id}")
async def update_workspace_project(
    project_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    proj = (
        await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == project_id))
    ).scalar_one_or_none()
    if proj is None:
        raise HTTPException(status_code=404, detail="Workspace project not found")
    for k in ("title", "summary", "status", "priority", "areaId", "goalId"):
        if k in body:
            setattr(proj, k, body[k])
    if "targetDate" in body:
        proj.targetDate = _parse_iso_dt(body["targetDate"])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True, "id": proj.id}


@router.delete("/api/admin/life-os/projects/{project_id}")
async def delete_workspace_project(
    project_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(WorkspaceProject).where(WorkspaceProject.id == project_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


# ---------------------------------------------------------------------------
# Tasks & Subtasks
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/tasks")
async def list_tasks_route(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status_filter: str | None = Query(default=None, alias="status"),
    priority: str | None = Query(default=None),
    workspaceProjectId: str | None = Query(default=None),
    goalId: str | None = Query(default=None),
) -> dict[str, Any]:
    stmt = (
        select(JarvisTask)
        .options(selectinload(JarvisTask.subtasks))
        .order_by(JarvisTask.createdAt.desc())
    )
    if priority:
        stmt = stmt.where(JarvisTask.priority == priority)
    if workspaceProjectId:
        stmt = stmt.where(JarvisTask.workspaceProjectId == workspaceProjectId)
    if goalId:
        stmt = stmt.where(JarvisTask.goalId == goalId)
    rows = (await db.execute(stmt)).scalars().all()
    if status_filter:
        norm = _norm_status(status_filter)
        rows = [r for r in rows if _norm_status(r.status) == norm]
    return {"tasks": [_serialize_task(r) for r in rows]}


@router.post("/api/admin/life-os/tasks", status_code=201)
async def create_task_route(
    body: dict[str, Any],
    request: Request,
    background_tasks: BackgroundTasks,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    title = str(body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Task title is required.")
    if not body.get("confirmDuplicate"):
        open_tasks = (
            (await db.execute(select(JarvisTask).where(JarvisTask.status != "completed")))
            .scalars()
            .all()
        )
        for existing in open_tasks:
            if existing.title.strip().lower() == title.lower():
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": f'An open task titled "{existing.title}" already exists.',
                        "warning": "possible_duplicate",
                        "duplicate": {"id": existing.id, "title": existing.title},
                    },
                )

    raw_status = str(body.get("status") or "todo")
    task = JarvisTask(
        title=title,
        description=body.get("description"),
        status="pending" if raw_status == "pending" else raw_status,
        priority=str(body.get("priority") or "medium"),
        projectTag=str(body.get("projectTag") or "personal"),
        dueDate=_parse_iso_dt(body.get("dueDate")),
        estimatedMinutes=body.get("estimatedMinutes"),
        workspaceProjectId=body.get("workspaceProjectId"),
        goalId=body.get("goalId"),
        syncStatus="pending_push",
    )
    db.add(task)
    await db.commit()
    hydrated = (
        await db.execute(
            select(JarvisTask)
            .options(selectinload(JarvisTask.subtasks))
            .where(JarvisTask.id == task.id)
        )
    ).scalar_one()
    await invalidate_state_snapshot(get_redis(request))
    background_tasks.add_task(enqueue_google_task_push, hydrated.id)
    return JSONResponse(status_code=201, content={"task": _serialize_task(hydrated)})


@router.patch("/api/admin/life-os/tasks/{task_id}")
async def update_task_route(
    task_id: str,
    body: dict[str, Any],
    request: Request,
    background_tasks: BackgroundTasks,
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
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    for k in (
        "title",
        "description",
        "status",
        "priority",
        "projectTag",
        "estimatedMinutes",
        "workspaceProjectId",
        "goalId",
    ):
        if k in body:
            setattr(task, k, body[k])
    if "dueDate" in body:
        task.dueDate = _parse_iso_dt(body["dueDate"])
    task.syncStatus = "pending_push"
    await db.commit()
    await db.refresh(task)
    await invalidate_state_snapshot(get_redis(request))
    background_tasks.add_task(enqueue_google_task_push, task.id)
    return {"task": _serialize_task(task)}


@router.delete("/api/admin/life-os/tasks/{task_id}")
async def delete_task_route(
    task_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    existing = (
        await db.execute(select(JarvisTask).where(JarvisTask.id == task_id))
    ).scalar_one_or_none()
    google_id = existing.googleTaskId if existing else None
    google_list_id = (existing.googleTaskListId or "@default") if existing else "@default"
    await db.execute(delete(JarvisTask).where(JarvisTask.id == task_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    if google_id:
        background_tasks.add_task(enqueue_google_task_delete, google_id, google_list_id)
    return {"success": True}


@router.post("/api/admin/life-os/tasks/{task_id}/subtasks", status_code=201)
async def create_subtask_route(
    task_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    title = str(body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Subtask title is required.")
    subtask = TaskSubtask(
        taskId=task_id,
        title=title,
        isCompleted=bool(body.get("isCompleted", False)),
        sortOrder=int(body.get("sortOrder", 0)),
    )
    db.add(subtask)
    await db.commit()
    await db.refresh(subtask)
    await invalidate_state_snapshot(get_redis(request))
    return {
        "subtask": {"id": subtask.id, "title": subtask.title, "isCompleted": subtask.isCompleted}
    }


@router.patch("/api/admin/life-os/tasks/{task_id}/subtasks/{subtask_id}")
async def update_subtask_route(
    task_id: str,
    subtask_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    sub = (
        await db.execute(
            select(TaskSubtask).where(TaskSubtask.id == subtask_id, TaskSubtask.taskId == task_id)
        )
    ).scalar_one_or_none()
    if sub is None:
        raise HTTPException(status_code=404, detail="Subtask not found")
    for k in ("title", "isCompleted", "sortOrder"):
        if k in body:
            setattr(sub, k, body[k])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.delete("/api/admin/life-os/tasks/{task_id}/subtasks/{subtask_id}")
async def delete_subtask_route(
    task_id: str,
    subtask_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(
        delete(TaskSubtask).where(TaskSubtask.id == subtask_id, TaskSubtask.taskId == task_id)
    )
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


# ---------------------------------------------------------------------------
# Habits
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/habits")
async def get_habits_studio(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    today_ist = get_ist_today_date()
    defs = (
        (await db.execute(select(HabitDefinition).order_by(HabitDefinition.sortOrder.asc())))
        .scalars()
        .all()
    )
    logs = (await db.execute(select(HabitLog))).scalars().all()
    by_habit_today = {
        log.habitName.lower(): log.completed for log in logs if log.logDate == today_ist
    }
    return {
        "istDate": today_ist.isoformat(),
        "habits": [
            {
                "id": h.id,
                "name": h.name,
                "description": h.description,
                "cadence": h.cadence,
                "scheduledDays": h.scheduledDays,
                "targetPerWeek": h.targetPerWeek,
                "areaId": h.areaId,
                "goalId": h.goalId,
                "isActive": h.isActive,
                "completedToday": bool(by_habit_today.get(h.name.lower(), False)),
            }
            for h in defs
        ],
    }


@router.post("/api/admin/life-os/habits", status_code=201)
async def create_habit(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    name = str(body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Habit name is required.")
    habit = HabitDefinition(
        name=name,
        description=body.get("description"),
        cadence=str(body.get("cadence") or "daily"),
        scheduledDays=list(body.get("scheduledDays") or []),
        targetPerWeek=int(body.get("targetPerWeek") or 7),
        areaId=body.get("areaId"),
        goalId=body.get("goalId"),
    )
    db.add(habit)
    await db.commit()
    await db.refresh(habit)
    await invalidate_state_snapshot(get_redis(request))
    studio = await get_habits_studio(None, db)  # type: ignore[arg-type]
    return {"habit": {"id": habit.id, "name": habit.name}, "studio": studio}


@router.patch("/api/admin/life-os/habits/{habit_id}")
async def update_habit(
    habit_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=404, detail="Habit not found")
    for k in (
        "name",
        "description",
        "cadence",
        "scheduledDays",
        "targetPerWeek",
        "areaId",
        "goalId",
        "isActive",
    ):
        if k in body:
            setattr(habit, k, body[k])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.delete("/api/admin/life-os/habits/{habit_id}")
async def delete_habit(
    habit_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(HabitDefinition).where(HabitDefinition.id == habit_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.post("/api/admin/life-os/habits/{habit_id}/log")
async def log_habit_route(
    habit_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    habit = (
        await db.execute(select(HabitDefinition).where(HabitDefinition.id == habit_id))
    ).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=404, detail="Habit not found")
    today_ist = get_ist_today_date()
    completed = bool(body.get("completed", True))
    existing = (
        await db.execute(
            select(HabitLog).where(
                HabitLog.habitName == habit.name,
                HabitLog.logDate == today_ist,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        db.add(HabitLog(habitName=habit.name, logDate=today_ist, completed=completed))
    else:
        existing.completed = completed
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True, "habitName": habit.name, "completed": completed}


# ---------------------------------------------------------------------------
# Money OS (Budgets, Commitments, Entries)
# ---------------------------------------------------------------------------


@router.get("/api/admin/life-os/finance")
async def get_money_os(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    summary = await get_state_summary(db)
    budgets = (await db.execute(select(FinanceBudget))).scalars().all()
    commitments = (await db.execute(select(RecurringCommitment))).scalars().all()
    entries = (
        (await db.execute(select(FinanceEntry).order_by(FinanceEntry.date.desc()).limit(50)))
        .scalars()
        .all()
    )
    return {
        "summary": summary["finance"],
        "budgets": [
            {
                "id": b.id,
                "category": b.category,
                "monthlyLimitPaise": b.monthlyLimitPaise,
                "isActive": b.isActive,
            }
            for b in budgets
        ],
        "commitments": [
            {
                "id": c.id,
                "title": c.title,
                "category": c.category,
                "amountPaise": c.amountPaise,
                "dayOfMonth": c.dayOfMonth,
                "isActive": c.isActive,
                "note": c.note,
            }
            for c in commitments
        ],
        "entries": [
            {
                "id": e.id,
                "amount": e.amount,
                "amountPaise": e.amountPaise,
                "type": e.type,
                "category": e.category,
                "description": e.description,
                "date": e.date.isoformat(),
                "voidedAt": e.voidedAt.isoformat() if e.voidedAt else None,
            }
            for e in entries
        ],
    }


@router.get("/api/admin/life-os/finance/budgets")
async def list_budgets(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (await db.execute(select(FinanceBudget))).scalars().all()
    return {
        "budgets": [
            {
                "id": b.id,
                "category": b.category,
                "monthlyLimitPaise": b.monthlyLimitPaise,
                "isActive": b.isActive,
            }
            for b in rows
        ]
    }


@router.post("/api/admin/life-os/finance/budgets", status_code=201)
async def create_budget(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    budget = FinanceBudget(
        category=str(body.get("category") or "general").strip().lower(),
        monthlyLimitPaise=int(body.get("monthlyLimitPaise") or 0),
        isActive=bool(body.get("isActive", True)),
    )
    db.add(budget)
    await db.commit()
    await db.refresh(budget)
    await invalidate_state_snapshot(get_redis(request))
    return {"budget": {"id": budget.id, "category": budget.category}}


@router.patch("/api/admin/life-os/finance/budgets/{budget_id}")
async def update_budget(
    budget_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    budget = (
        await db.execute(select(FinanceBudget).where(FinanceBudget.id == budget_id))
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Budget not found")
    for k in ("category", "monthlyLimitPaise", "isActive"):
        if k in body:
            setattr(budget, k, body[k])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.delete("/api/admin/life-os/finance/budgets/{budget_id}")
async def delete_budget(
    budget_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(FinanceBudget).where(FinanceBudget.id == budget_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.get("/api/admin/life-os/finance/commitments")
async def list_commitments(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (await db.execute(select(RecurringCommitment))).scalars().all()
    return {
        "commitments": [
            {
                "id": c.id,
                "title": c.title,
                "category": c.category,
                "amountPaise": c.amountPaise,
                "dayOfMonth": c.dayOfMonth,
                "isActive": c.isActive,
                "note": c.note,
            }
            for c in rows
        ]
    }


@router.post("/api/admin/life-os/finance/commitments", status_code=201)
async def create_commitment(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    commitment = RecurringCommitment(
        title=str(body.get("title") or "").strip(),
        category=str(body.get("category") or "bills").strip().lower(),
        amountPaise=int(body.get("amountPaise") or 0),
        dayOfMonth=int(body.get("dayOfMonth") or 1),
        note=body.get("note"),
    )
    db.add(commitment)
    await db.commit()
    await db.refresh(commitment)
    await invalidate_state_snapshot(get_redis(request))
    return {"commitment": {"id": commitment.id, "title": commitment.title}}


@router.patch("/api/admin/life-os/finance/commitments/{commitment_id}")
async def update_commitment(
    commitment_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    c = (
        await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    ).scalar_one_or_none()
    if c is None:
        raise HTTPException(status_code=404, detail="Commitment not found")
    for k in ("title", "category", "amountPaise", "dayOfMonth", "isActive", "note"):
        if k in body:
            setattr(c, k, body[k])
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.delete("/api/admin/life-os/finance/commitments/{commitment_id}")
async def delete_commitment(
    commitment_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


@router.post("/api/admin/life-os/finance/commitments/{commitment_id}/pay")
async def pay_commitment(
    commitment_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    c = (
        await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == commitment_id))
    ).scalar_one_or_none()
    if c is None:
        raise HTTPException(status_code=404, detail="Commitment not found")

    today = get_ist_today_date()
    month_start = datetime(today.year, today.month, 1, tzinfo=IST)
    existing_paid = (
        await db.execute(
            select(FinanceEntry).where(
                FinanceEntry.voidedAt.is_(None),
                FinanceEntry.description == c.title,
                FinanceEntry.amountPaise == c.amountPaise,
                FinanceEntry.date >= month_start,
            )
        )
    ).scalar_one_or_none()
    if existing_paid is not None:
        return JSONResponse(
            status_code=409,
            content={"error": f'"{c.title}" is already logged for this IST month.'},
        )

    entry_type = "loan_payment" if "loan" in c.category.lower() else "expense"
    db.add(
        FinanceEntry(
            amount=round(c.amountPaise / 100.0, 2),
            amountPaise=c.amountPaise,
            type=entry_type,
            category=c.category,
            description=c.title,
        )
    )
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return JSONResponse(status_code=200, content={"success": True})


class FinanceEntryCreatePayload(BaseModel):
    amountRupees: float = Field(gt=0)
    type: Literal["expense", "income", "loan_payment"]
    category: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=1, max_length=500)


@router.post("/api/admin/life-os/finance/entries", status_code=201)
async def create_finance_entry(
    payload: FinanceEntryCreatePayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    paise = round(payload.amountRupees * 100)
    entry = FinanceEntry(
        amount=round(payload.amountRupees, 2),
        amountPaise=paise,
        type=payload.type,
        category=payload.category.strip().lower(),
        description=payload.description.strip(),
    )
    db.add(entry)
    await db.commit()
    await db.refresh(entry)
    await invalidate_state_snapshot(get_redis(request))
    return {"entry": {"id": entry.id, "amountPaise": entry.amountPaise}}


@router.post("/api/admin/life-os/finance/entries/{entry_id}/void")
async def void_finance_entry(
    entry_id: str,
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    entry = (
        await db.execute(select(FinanceEntry).where(FinanceEntry.id == entry_id))
    ).scalar_one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Finance entry not found")
    entry.voidedAt = datetime.now(UTC)
    entry.voidReason = str(body.get("reason") or "Voided by user")
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True}


# ---------------------------------------------------------------------------
# Quick Action Chips (/api/jarvis/actions/quick)
# ---------------------------------------------------------------------------


@router.post("/api/jarvis/actions/quick")
async def execute_quick_action(
    body: dict[str, Any],
    request: Request,
    background_tasks: BackgroundTasks,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    kind = str(body.get("kind") or "")
    redis_client = get_redis(request)
    idem_key = body.get("idempotencyKey")
    if redis_client is not None and idem_key:
        try:
            acquired = await redis_client.set(f"jarvis:idempotency:{idem_key}", "1", ex=60, nx=True)
            if not acquired:
                return {"ok": True, "success": True, "deduped": True, "deduplicated": True}
        except (RedisError, OSError):
            pass

    if kind in ("task_complete", "task_not_done"):
        task_id = str(body.get("taskId") or "")
        task = (
            await db.execute(select(JarvisTask).where(JarvisTask.id == task_id))
        ).scalar_one_or_none()
        if task is None:
            raise HTTPException(status_code=404, detail="Task not found")
        task.status = "completed" if kind == "task_complete" else "todo"
        task.syncStatus = "pending_push"
        await db.commit()
        await invalidate_state_snapshot(redis_client)
        background_tasks.add_task(enqueue_google_task_push, task.id)
        return {"ok": True, "success": True, "mutatedDomains": ["tasks"]}

    if kind in ("habit_mark", "habit_unmark"):
        habit_name = str(body.get("habitName") or "").strip()
        if not habit_name:
            raise HTTPException(status_code=400, detail="habitName is required")
        today_ist = get_ist_today_date()
        completed = kind == "habit_mark"
        existing = (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.habitName == habit_name,
                    HabitLog.logDate == today_ist,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            db.add(HabitLog(habitName=habit_name, logDate=today_ist, completed=completed))
        else:
            existing.completed = completed
        await db.commit()
        await invalidate_state_snapshot(redis_client)
        return {"ok": True, "success": True, "mutatedDomains": ["habits"]}

    if kind in ("proposal_approve", "proposal_reject"):
        prop_id = str(body.get("proposalId") or "")
        decision = "approve" if kind == "proposal_approve" else "reject"
        try:
            return await decide_approval(db, redis_client, prop_id, decision, channel="web")
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    raise HTTPException(status_code=400, detail=f"Unsupported action kind: {kind}")


# ---------------------------------------------------------------------------
# Universal Idempotent Approval Engine (/api/jarvis/approvals/*)
# ---------------------------------------------------------------------------


class ApprovalDecisionPayload(BaseModel):
    decision: Literal["approve", "reject", "modify"]
    modifiedPayload: dict[str, Any] | None = None
    channel: str = "web"


@router.post("/api/jarvis/approvals/{proposal_id}/decide")
async def decide_jarvis_approval(
    proposal_id: str,
    payload: ApprovalDecisionPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    try:
        return await decide_approval(
            db,
            get_redis(request),
            proposal_id,
            payload.decision,
            modified_payload=payload.modifiedPayload,
            channel=payload.channel,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/jarvis/approvals/stream")
async def stream_approval_events(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> StreamingResponse:
    redis_client = get_redis(request)

    async def event_stream() -> Any:
        if redis_client is None or not hasattr(redis_client, "pubsub"):
            while not await request.is_disconnected():
                yield ": ping\n\n"
                await asyncio.sleep(15.0)
            return

        pubsub = redis_client.pubsub()
        await pubsub.subscribe(APPROVAL_EVENTS_CHANNEL)
        try:
            yield 'event: connected\ndata: {"ok": true}\n\n'
            while not await request.is_disconnected():
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=15.0)
                if msg is None:
                    yield ": ping\n\n"
                    continue
                if msg.get("type") != "message":
                    continue
                raw_data = msg.get("data")
                if isinstance(raw_data, bytes):
                    raw_data = raw_data.decode("utf-8", errors="ignore")
                yield f"event: approval_decided\ndata: {raw_data}\n\n"
        except asyncio.CancelledError:
            raise
        finally:
            with contextlib.suppress(RedisError, OSError):
                await pubsub.unsubscribe(APPROVAL_EVENTS_CHANNEL)
                if hasattr(pubsub, "aclose"):
                    await pubsub.aclose()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
