"""JarvisSkill registry and headless runner SSE routes."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id, get_redis
from app.db.models.skills_artifacts import JarvisSkill
from app.db.session import get_db_session
from app.obsidian.vault_service import resolve_tenant_vault_root
from app.services.arms_entitlements import (
    check_custom_skill_cap,
    check_effort_level,
    resolve_arms_tier,
)
from app.skills.registry import (
    SLUG_RE,
    scan_vault_skills,
    seed_starter_skills,
    upsert_skill_from_file,
)
from app.skills.runner import sse_skill_run

router = APIRouter(tags=["jarvis-skills"])


class CreateSkillPayload(BaseModel):
    slug: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=4, max_length=2000)
    category: str = "ops"


class RunSkillPayload(BaseModel):
    modelOverride: str | None = None
    effortLevel: str = "medium"
    inputParams: dict[str, Any] | None = None
    triggerSource: str = "dashboard"


@router.get("/api/jarvis/skills")
async def list_skills(
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    await seed_starter_skills(db, tenant_id=tid)
    await scan_vault_skills(db, tenant_id=tid)
    await db.commit()
    rows = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(JarvisSkill.tenantId == tid)
                .order_by(JarvisSkill.isPinnedToDeck.desc(), JarvisSkill.name.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "skills": [
            {
                "slug": s.slug,
                "name": s.name,
                "description": s.description,
                "category": s.category,
                "defaultModel": s.defaultModel,
                "defaultEffort": s.defaultEffort,
                "outputKind": s.outputKind,
                "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
                "lastRunStatus": s.lastRunStatus,
                "isPinnedToDeck": s.isPinnedToDeck,
            }
            for s in rows
        ]
    }


@router.post("/api/jarvis/skills")
async def create_skill(
    payload: CreateSkillPayload,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug):
        raise HTTPException(status_code=400, detail="Invalid slug.")
    tid = get_current_tenant_id()
    gate = await check_custom_skill_cap(db, tid)
    if not gate.allowed:
        raise HTTPException(status_code=402, detail=gate.reason)
    root = resolve_tenant_vault_root(get_settings().obsidian_vault_path, tid)
    folder = root / "90-Skills" / slug
    if folder.exists():
        raise HTTPException(status_code=409, detail="Skill folder already exists.")
    folder.mkdir(parents=True, exist_ok=True)
    skill_md = folder / "SKILL.md"
    content = (
        f"---\nslug: {slug}\nname: {payload.name}\ncategory: {payload.category}\n---\n\n"
        f"{payload.description}\n"
    )
    skill_md.write_text(content, encoding="utf-8")
    rel = f"90-Skills/{slug}/SKILL.md"
    row = await upsert_skill_from_file(db, tenant_id=tid, vault_rel=rel, skill_md_text=content)
    await db.commit()
    return {"ok": True, "slug": row.slug if row else slug}


@router.post("/api/jarvis/skills/{slug}/run")
async def run_skill(
    slug: str,
    payload: RunSkillPayload,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> StreamingResponse:
    if not SLUG_RE.match(slug):
        raise HTTPException(status_code=400, detail="Invalid slug.")
    tid = get_current_tenant_id()
    tier = await resolve_arms_tier(db, tid)
    effort_gate = check_effort_level(tier, payload.effortLevel)
    if not effort_gate.allowed:
        raise HTTPException(status_code=402, detail=effort_gate.reason)
    return StreamingResponse(
        sse_skill_run(
            db,
            slug=slug,
            model_override=payload.modelOverride,
            effort_level=payload.effortLevel,
            trigger_source=payload.triggerSource,
            input_params=payload.inputParams,
            redis_client=get_redis(request),
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
