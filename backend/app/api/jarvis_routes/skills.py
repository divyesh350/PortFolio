"""Jarvis skills."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.jarvis_routes.shared import _get_redis
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.skills_artifacts import JarvisSkill
from app.db.session import get_db_session
from app.services.orchestrator import (
    execute_skill_run,
)

router = APIRouter()


class SkillCreate(BaseModel):
    slug: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    description: str
    category: str = "ops"
    vaultPath: str
    referenceFilesJson: list[str] = []
    defaultModel: str = "auto"
    defaultEffort: str = "medium"
    outputKind: str = "markdown"
    requiresApproval: bool = False
    isPinnedToDeck: bool = True
    isSystemTemplate: bool = False


class SkillUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    vaultPath: str | None = None
    referenceFilesJson: list[str] | None = None
    defaultModel: str | None = None
    defaultEffort: str | None = None
    outputKind: str | None = None
    requiresApproval: bool | None = None
    isPinnedToDeck: bool | None = None
    isSystemTemplate: bool | None = None


class SkillRunRequest(BaseModel):
    model: str = "auto"
    effort: str = "medium"
    inputParams: dict[str, Any] | None = None


@router.get("/skills")
async def list_skills(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    pinned_only: bool = False,
) -> list[dict[str, Any]]:
    query = select(JarvisSkill).order_by(JarvisSkill.createdAt.desc())
    if pinned_only:
        query = query.where(JarvisSkill.isPinnedToDeck.is_(True))
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": s.id,
            "slug": s.slug,
            "name": s.name,
            "description": s.description,
            "category": s.category,
            "vaultPath": s.vaultPath,
            "referenceFilesJson": s.referenceFilesJson,
            "defaultModel": s.defaultModel,
            "defaultEffort": s.defaultEffort,
            "outputKind": s.outputKind,
            "requiresApproval": s.requiresApproval,
            "isPinnedToDeck": s.isPinnedToDeck,
            "isSystemTemplate": s.isSystemTemplate,
            "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
            "lastRunStatus": s.lastRunStatus,
            "lifecycleStage": s.lifecycleStage,
            "testSuccessCount": s.testSuccessCount,
            "testFixCount": s.testFixCount,
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/skills", status_code=201)
async def create_skill(
    payload: SkillCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == payload.slug))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Skill with slug '{payload.slug}' already exists"
        )
    skill = JarvisSkill(
        slug=payload.slug,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        vaultPath=payload.vaultPath,
        referenceFilesJson=payload.referenceFilesJson,
        defaultModel=payload.defaultModel,
        defaultEffort=payload.defaultEffort,
        outputKind=payload.outputKind,
        requiresApproval=payload.requiresApproval,
        isPinnedToDeck=payload.isPinnedToDeck,
        isSystemTemplate=payload.isSystemTemplate,
    )
    db.add(skill)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.get("/skills/{slug}")
async def get_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    return {
        "id": skill.id,
        "slug": skill.slug,
        "name": skill.name,
        "description": skill.description,
        "category": skill.category,
        "vaultPath": skill.vaultPath,
        "referenceFilesJson": skill.referenceFilesJson,
        "defaultModel": skill.defaultModel,
        "defaultEffort": skill.defaultEffort,
        "outputKind": skill.outputKind,
        "requiresApproval": skill.requiresApproval,
        "isPinnedToDeck": skill.isPinnedToDeck,
        "isSystemTemplate": skill.isSystemTemplate,
        "lastRunAt": skill.lastRunAt.isoformat() if skill.lastRunAt else None,
        "lastRunStatus": skill.lastRunStatus,
        "lifecycleStage": skill.lifecycleStage,
        "testSuccessCount": skill.testSuccessCount,
        "testFixCount": skill.testFixCount,
        "createdAt": skill.createdAt.isoformat(),
    }


@router.patch("/skills/{slug}")
async def update_skill(
    slug: str,
    payload: SkillUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(skill, field, val)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.delete("/skills/{slug}")
async def delete_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    await db.delete(skill)
    await db.commit()
    return {"success": True}


@router.post("/skills/{slug}/run")
async def run_skill(
    slug: str,
    payload: SkillRunRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")

    return await execute_skill_run(
        db,
        _get_redis(request),
        skill=skill,
        model_requested=payload.model,
        effort=payload.effort,
        input_params=payload.inputParams,
        disconnect_check=request.is_disconnected,
    )
