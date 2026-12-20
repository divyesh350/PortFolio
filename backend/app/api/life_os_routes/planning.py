"""Life_os planning."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.life_os import (
    LifeArea,
    LifeGoal,
    WorkspaceProject,
)
from app.db.session import get_db_session

router = APIRouter()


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
