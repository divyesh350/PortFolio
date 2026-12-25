"""JARVIS skills."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, owned, resolve_account_scope
from app.db.models.skills_artifacts import JarvisSkill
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
    admin: SignedInAdmin,
    db: DatabaseSession,
    pinned_only: bool = False,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope(admin)
    query = (
        select(JarvisSkill).where(*owned(JarvisSkill, scope)).order_by(JarvisSkill.createdAt.desc())
    )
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
            "currentVersionId": s.currentVersionId,
            "testSuccessCount": s.testSuccessCount,
            "testFixCount": s.testFixCount,
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/skills", status_code=201)
async def create_skill(
    payload: SkillCreate,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    existing = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill), JarvisSkill.slug == payload.slug)
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Skill with slug '{payload.slug}' already exists"
        )
    scope = resolve_account_scope()
    skill = JarvisSkill(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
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
    await db.flush()
    from app.services.skill_learning import ensure_active_version

    await ensure_active_version(db, skill, instructions=payload.description)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.get("/skills/{slug}/versions")
async def list_skill_versions(
    slug: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    from app.services.skill_learning import list_owned_versions

    rows = await list_owned_versions(db, skill.id)
    rows.sort(key=lambda row: row.version, reverse=True)
    return [
        {
            "id": row.id,
            "version": row.version,
            "status": row.status,
            "instructionsHash": row.instructionsHash,
            "parentVersionId": row.parentVersionId,
            "createdAt": row.createdAt.isoformat() if row.createdAt else None,
            "current": row.id == skill.currentVersionId,
        }
        for row in rows
    ]


@router.post("/skills/{slug}/rollback")
async def rollback_skill(
    slug: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    from app.services.skill_learning import rollback_skill_version

    try:
        restored = await rollback_skill_version(db, skill)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    await db.commit()
    return {
        "id": skill.id,
        "slug": skill.slug,
        "currentVersionId": skill.currentVersionId,
        "restoredVersion": restored.version,
    }


@router.get("/skills/{slug}")
async def get_skill(
    slug: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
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
        "currentVersionId": skill.currentVersionId,
        "testSuccessCount": skill.testSuccessCount,
        "testFixCount": skill.testFixCount,
        "createdAt": skill.createdAt.isoformat(),
    }


@router.patch("/skills/{slug}")
async def update_skill(
    slug: str,
    payload: SkillUpdate,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    updates = payload.model_dump(exclude_unset=True)
    for field, val in updates.items():
        setattr(skill, field, val)
    if "description" in updates:
        from app.services.skill_learning import (
            activate_skill_version,
            ensure_active_version,
            propose_skill_revision,
        )
        from app.services.skill_run_guards import skill_instruction_text

        instructions = skill_instruction_text(skill)
        current = await ensure_active_version(db, skill, instructions=instructions)
        if (current.manifest or {}).get("instructions") != instructions:
            candidate = await propose_skill_revision(
                db,
                skill=skill,
                parent=current,
                instructions=instructions,
                manifest={
                    "requiresApproval": skill.requiresApproval,
                    "permittedTools": (current.manifest or {}).get("permittedTools")
                    or ["workspace_read"],
                },
            )
            await activate_skill_version(db, skill, candidate, approved=True)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.delete("/skills/{slug}")
async def delete_skill(
    slug: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    skill = (
        await db.execute(
            select(JarvisSkill).where(*owned(JarvisSkill, scope), JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")

    return await execute_skill_run(
        db,
        get_redis(request),
        skill=skill,
        model_requested=payload.model,
        effort=payload.effort,
        input_params=payload.inputParams,
        disconnect_check=request.is_disconnected,
    )
