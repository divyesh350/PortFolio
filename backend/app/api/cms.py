"""
File: cms.py
Description: Public and Admin CMS + Resume endpoints preserving 100% of v10 URL contracts.

Responsibilities:
    - Serve published Projects, Experiences, SkillGroups, SkillMarqueeRows, and active Resume PDF.
    - Provide authenticated CRUD, reorder, duplicate merge, and multimodal Resume upload/sync.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal
from urllib.parse import quote

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis
from app.db.models.cms import (
    Experience,
    Project,
    ResumeDocument,
    SkillGroup,
    SkillMarqueeRow,
)
from app.db.session import get_db_session
from app.google_workspace.auth import GoogleAuthError, google_authorized_fetch
from app.services.b2_storage import (
    build_resume_b2_key,
    get_b2_bytes,
    resolve_b2_settings,
    upload_b2_bytes,
)
from app.services.candidate_profile import hydrate_candidate_profile_from_resume
from app.services.resume_service import (
    MAX_RESUME_PDF_BYTES,
    apply_resume_portfolio_sync,
    build_resume_summary_text,
    compute_content_hash,
    compute_resume_portfolio_diff,
    embed_resume_to_brain,
    parse_resume_pdf_with_gemini,
    slugify,
)

router = APIRouter(tags=["cms"])
logger = logging.getLogger(__name__)


def _serialize_project(p: Project) -> dict[str, Any]:
    return {
        "id": p.id,
        "slug": p.slug,
        "externalKey": p.externalKey,
        "contentHash": p.contentHash,
        "title": p.title,
        "summary": p.summary,
        "techStack": p.techStack,
        "liveUrl": p.liveUrl,
        "repoUrl": p.repoUrl,
        "isFeatured": p.isFeatured,
        "isPublished": p.isPublished,
        "sortOrder": p.sortOrder,
        "createdAt": p.createdAt.isoformat(),
        "updatedAt": p.updatedAt.isoformat(),
    }


def _serialize_experience(e: Experience) -> dict[str, Any]:
    return {
        "id": e.id,
        "externalKey": e.externalKey,
        "highlightsHash": e.highlightsHash,
        "role": e.role,
        "company": e.company,
        "companyUrl": e.companyUrl,
        "location": e.location,
        "employmentType": e.employmentType,
        "period": e.period,
        "isCurrent": e.isCurrent,
        "summary": e.summary,
        "highlights": e.highlights,
        "techStack": e.techStack,
        "isPublished": e.isPublished,
        "sortOrder": e.sortOrder,
        "createdAt": e.createdAt.isoformat(),
        "updatedAt": e.updatedAt.isoformat(),
    }


def _serialize_skill_group(g: SkillGroup) -> dict[str, Any]:
    return {
        "id": g.id,
        "title": g.title,
        "items": g.items,
        "isPublished": g.isPublished,
        "sortOrder": g.sortOrder,
        "createdAt": g.createdAt.isoformat(),
        "updatedAt": g.updatedAt.isoformat(),
    }


def _serialize_marquee_row(r: SkillMarqueeRow) -> dict[str, Any]:
    return {
        "id": r.id,
        "direction": r.direction,
        "shiftPercent": r.shiftPercent,
        "items": r.items,
        "isPublished": r.isPublished,
        "sortOrder": r.sortOrder,
        "createdAt": r.createdAt.isoformat(),
        "updatedAt": r.updatedAt.isoformat(),
    }


def _serialize_resume_meta(r: ResumeDocument) -> dict[str, Any]:
    return {
        "id": r.id,
        "version": r.version,
        "fileName": r.fileName,
        "mimeType": r.mimeType,
        "fileSize": r.fileSize,
        "summaryText": r.summaryText,
        "parsedJson": r.parsedJson,
        "isActive": r.isActive,
        "createdAt": r.createdAt.isoformat(),
    }


# ---------------------------------------------------------------------------
# Public Portfolio & Resume Endpoints
# ---------------------------------------------------------------------------


@router.get("/api/projects")
async def list_public_projects(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(Project)
                .where(Project.isPublished.is_(True))
                .order_by(Project.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return [_serialize_project(r) for r in rows]


@router.get("/api/experience")
async def list_public_experiences(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(Experience)
                .where(Experience.isPublished.is_(True))
                .order_by(Experience.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return [_serialize_experience(r) for r in rows]


@router.get("/api/skills")
async def list_public_skills(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    groups = (
        (
            await db.execute(
                select(SkillGroup)
                .where(SkillGroup.isPublished.is_(True))
                .order_by(SkillGroup.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    rows = (
        (
            await db.execute(
                select(SkillMarqueeRow)
                .where(SkillMarqueeRow.isPublished.is_(True))
                .order_by(SkillMarqueeRow.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "skillGroups": [_serialize_skill_group(g) for g in groups],
        "marqueeRows": [_serialize_marquee_row(r) for r in rows],
    }


@router.get("/api/portfolio")
async def get_public_portfolio(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Unified public portfolio payload consumed by Next.js thin SSR page."""
    projects = await list_public_projects(db)
    experiences = await list_public_experiences(db)
    skills = await list_public_skills(db)
    active_resume = (
        await db.execute(
            select(ResumeDocument.id).where(ResumeDocument.isActive.is_(True)).limit(1)
        )
    ).scalar_one_or_none()
    return {
        "projects": projects,
        "experiences": experiences,
        "skillGroups": skills["skillGroups"],
        "marqueeRows": skills["marqueeRows"],
        "hasActiveResume": active_resume is not None,
    }


@router.get("/api/resume")
async def download_active_resume(db: Annotated[AsyncSession, Depends(get_db_session)]) -> Response:
    active = (
        await db.execute(
            select(ResumeDocument)
            .where(ResumeDocument.isActive.is_(True))
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if active is None:
        return JSONResponse(
            status_code=404, content={"error": "No active resume is published yet."}
        )

    payload: bytes | None = None
    if active.b2ObjectKey:
        b2_cfg = await resolve_b2_settings(db)
        if b2_cfg is not None:
            payload = await get_b2_bytes(b2_cfg, active.b2ObjectKey)
    if payload is None and active.fileBytes:
        payload = bytes(active.fileBytes)
    if not payload:
        return JSONResponse(
            status_code=404, content={"error": "Active resume file bytes are unavailable."}
        )

    return Response(
        content=payload,
        status_code=200,
        media_type=active.mimeType or "application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="Divyesh-Bakaraniya-Resume.pdf"',
            "Content-Length": str(len(payload)),
            "Cache-Control": "public, s-maxage=3600",
        },
    )


# ---------------------------------------------------------------------------
# Admin CMS CRUD
# ---------------------------------------------------------------------------


class ProjectCreatePayload(BaseModel):
    title: str = Field(min_length=2, max_length=120)
    slug: str = Field(min_length=2, max_length=140)
    summary: str = Field(min_length=10, max_length=2000)
    techStack: list[str] = Field(min_length=1, max_length=20)
    liveUrl: str | None = None
    repoUrl: str | None = None
    isFeatured: bool = True
    isPublished: bool = True
    sortOrder: int | None = None
    confirmDuplicate: bool = False


class ProjectUpdatePayload(BaseModel):
    title: str | None = None
    slug: str | None = None
    summary: str | None = None
    techStack: list[str] | None = None
    liveUrl: str | None = None
    repoUrl: str | None = None
    isFeatured: bool | None = None
    isPublished: bool | None = None
    sortOrder: int | None = None


class ReorderPayload(BaseModel):
    orderedIds: list[str] = Field(min_length=1)


class ExperienceCreatePayload(BaseModel):
    role: str = Field(min_length=2, max_length=120)
    company: str = Field(min_length=2, max_length=160)
    companyUrl: str | None = None
    location: str = Field(min_length=2, max_length=120)
    employmentType: str | None = None
    period: str = Field(min_length=2, max_length=80)
    isCurrent: bool = False
    summary: str | None = None
    highlights: list[str] = Field(min_length=1, max_length=20)
    techStack: list[str] = Field(default_factory=list, max_length=30)
    isPublished: bool = True
    sortOrder: int | None = None


class ExperienceUpdatePayload(BaseModel):
    role: str | None = None
    company: str | None = None
    companyUrl: str | None = None
    location: str | None = None
    employmentType: str | None = None
    period: str | None = None
    isCurrent: bool | None = None
    summary: str | None = None
    highlights: list[str] | None = None
    techStack: list[str] | None = None
    isPublished: bool | None = None
    sortOrder: int | None = None


class SkillGroupCreatePayload(BaseModel):
    title: str = Field(min_length=2, max_length=120)
    items: list[str] = Field(min_length=1, max_length=30)
    isPublished: bool = True
    sortOrder: int | None = None


class SkillGroupUpdatePayload(BaseModel):
    title: str | None = None
    items: list[str] | None = None
    isPublished: bool | None = None
    sortOrder: int | None = None


class MarqueeCreatePayload(BaseModel):
    direction: Literal["left", "right"]
    shiftPercent: int = Field(default=16, ge=1, le=100)
    items: list[dict[str, Any]] = Field(min_length=1, max_length=40)
    isPublished: bool = True
    sortOrder: int | None = None


class MarqueeUpdatePayload(BaseModel):
    direction: Literal["left", "right"] | None = None
    shiftPercent: int | None = None
    items: list[dict[str, Any]] | None = None
    isPublished: bool | None = None
    sortOrder: int | None = None


class MergeContentPayload(BaseModel):
    entityType: Literal["project", "experience"]
    keepId: str = Field(min_length=1)
    removeId: str = Field(min_length=1)


@router.get("/api/admin/projects")
async def admin_list_projects(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (await db.execute(select(Project).order_by(Project.sortOrder.asc()))).scalars().all()
    return [_serialize_project(r) for r in rows]


@router.post("/api/admin/projects", status_code=201)
async def admin_create_project(
    payload: ProjectCreatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    if not payload.confirmDuplicate:
        existing = (await db.execute(select(Project))).scalars().all()
        norm_title = payload.title.strip().lower()
        for item in existing:
            if item.title.strip().lower() == norm_title or item.slug == payload.slug:
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": f'Possible duplicate of existing project "{item.title}".',
                        "warning": "possible_duplicate",
                        "matches": [
                            {
                                "id": item.id,
                                "title": item.title,
                                "slug": item.slug,
                                "score": 1.0,
                                "reason": "matching title or slug",
                            }
                        ],
                    },
                )

    max_order = (await db.execute(select(func.max(Project.sortOrder)))).scalar_one() or 0
    project = Project(
        title=payload.title.strip(),
        slug=slugify(payload.slug or payload.title),
        summary=payload.summary.strip(),
        techStack=payload.techStack,
        liveUrl=payload.liveUrl,
        repoUrl=payload.repoUrl,
        isFeatured=payload.isFeatured,
        isPublished=payload.isPublished,
        sortOrder=payload.sortOrder if payload.sortOrder is not None else max_order + 1,
        externalKey=f"proj:{slugify(payload.slug or payload.title)}",
        contentHash=compute_content_hash([payload.title, payload.summary, *payload.techStack]),
    )
    db.add(project)
    await db.commit()
    await db.refresh(project)
    return JSONResponse(status_code=201, content=_serialize_project(project))


@router.patch("/api/admin/projects/{project_id}")
async def admin_update_project(
    project_id: str,
    payload: ProjectUpdatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    project = (
        await db.execute(select(Project).where(Project.id == project_id))
    ).scalar_one_or_none()
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(project, field, val)
    await db.commit()
    await db.refresh(project)
    return _serialize_project(project)


@router.delete("/api/admin/projects/{project_id}")
async def admin_delete_project(
    project_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(Project).where(Project.id == project_id))
    await db.commit()
    return {"success": True}


@router.post("/api/admin/projects/reorder")
async def admin_reorder_projects(
    payload: ReorderPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    for idx, pid in enumerate(payload.orderedIds):
        await db.execute(update(Project).where(Project.id == pid).values(sortOrder=idx))
    await db.commit()
    return {"success": True}


@router.get("/api/admin/experience")
async def admin_list_experience(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(Experience).order_by(Experience.sortOrder.asc()))).scalars().all()
    )
    return [_serialize_experience(r) for r in rows]


@router.post("/api/admin/experience", status_code=201)
async def admin_create_experience(
    payload: ExperienceCreatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    max_order = (await db.execute(select(func.max(Experience.sortOrder)))).scalar_one() or 0
    exp = Experience(
        role=payload.role,
        company=payload.company,
        companyUrl=payload.companyUrl,
        location=payload.location,
        employmentType=payload.employmentType,
        period=payload.period,
        isCurrent=payload.isCurrent,
        summary=payload.summary,
        highlights=payload.highlights,
        techStack=payload.techStack,
        isPublished=payload.isPublished,
        sortOrder=payload.sortOrder if payload.sortOrder is not None else max_order + 1,
    )
    db.add(exp)
    await db.commit()
    await db.refresh(exp)
    return _serialize_experience(exp)


@router.patch("/api/admin/experience/{exp_id}")
async def admin_update_experience(
    exp_id: str,
    payload: ExperienceUpdatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    exp = (await db.execute(select(Experience).where(Experience.id == exp_id))).scalar_one_or_none()
    if exp is None:
        raise HTTPException(status_code=404, detail="Experience not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(exp, field, val)
    await db.commit()
    await db.refresh(exp)
    return _serialize_experience(exp)


@router.delete("/api/admin/experience/{exp_id}")
async def admin_delete_experience(
    exp_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(Experience).where(Experience.id == exp_id))
    await db.commit()
    return {"success": True}


@router.post("/api/admin/experience/reorder")
async def admin_reorder_experience(
    payload: ReorderPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    for idx, eid in enumerate(payload.orderedIds):
        await db.execute(update(Experience).where(Experience.id == eid).values(sortOrder=idx))
    await db.commit()
    return {"success": True}


@router.get("/api/admin/skills/groups")
async def admin_list_skill_groups(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(SkillGroup).order_by(SkillGroup.sortOrder.asc()))).scalars().all()
    )
    return [_serialize_skill_group(r) for r in rows]


@router.post("/api/admin/skills/groups", status_code=201)
async def admin_create_skill_group(
    payload: SkillGroupCreatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    max_order = (await db.execute(select(func.max(SkillGroup.sortOrder)))).scalar_one() or 0
    group = SkillGroup(
        title=payload.title,
        items=payload.items,
        isPublished=payload.isPublished,
        sortOrder=payload.sortOrder if payload.sortOrder is not None else max_order + 1,
    )
    db.add(group)
    await db.commit()
    await db.refresh(group)
    return _serialize_skill_group(group)


@router.patch("/api/admin/skills/groups/{group_id}")
async def admin_update_skill_group(
    group_id: str,
    payload: SkillGroupUpdatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    group = (
        await db.execute(select(SkillGroup).where(SkillGroup.id == group_id))
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(status_code=404, detail="Skill group not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(group, field, val)
    await db.commit()
    await db.refresh(group)
    return _serialize_skill_group(group)


@router.delete("/api/admin/skills/groups/{group_id}")
async def admin_delete_skill_group(
    group_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(SkillGroup).where(SkillGroup.id == group_id))
    await db.commit()
    return {"success": True}


@router.get("/api/admin/skills/marquee")
async def admin_list_marquee_rows(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(SkillMarqueeRow).order_by(SkillMarqueeRow.sortOrder.asc())))
        .scalars()
        .all()
    )
    return [_serialize_marquee_row(r) for r in rows]


@router.post("/api/admin/skills/marquee", status_code=201)
async def admin_create_marquee_row(
    payload: MarqueeCreatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    max_order = (await db.execute(select(func.max(SkillMarqueeRow.sortOrder)))).scalar_one() or 0
    row = SkillMarqueeRow(
        direction=payload.direction,
        shiftPercent=payload.shiftPercent,
        items=payload.items,
        isPublished=payload.isPublished,
        sortOrder=payload.sortOrder if payload.sortOrder is not None else max_order + 1,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _serialize_marquee_row(row)


@router.patch("/api/admin/skills/marquee/{row_id}")
async def admin_update_marquee_row(
    row_id: str,
    payload: MarqueeUpdatePayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    row = (
        await db.execute(select(SkillMarqueeRow).where(SkillMarqueeRow.id == row_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Marquee row not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(row, field, val)
    await db.commit()
    await db.refresh(row)
    return _serialize_marquee_row(row)


@router.delete("/api/admin/skills/marquee/{row_id}")
async def admin_delete_marquee_row(
    row_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(SkillMarqueeRow).where(SkillMarqueeRow.id == row_id))
    await db.commit()
    return {"success": True}


@router.post("/api/admin/content/merge")
async def admin_merge_content(
    payload: MergeContentPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    if payload.keepId == payload.removeId:
        raise HTTPException(status_code=400, detail="keepId and removeId must differ.")

    if payload.entityType == "project":
        keep = (
            await db.execute(select(Project).where(Project.id == payload.keepId))
        ).scalar_one_or_none()
        rem = (
            await db.execute(select(Project).where(Project.id == payload.removeId))
        ).scalar_one_or_none()
        if not keep or not rem:
            raise HTTPException(status_code=404, detail="Project record not found.")
        keep.techStack = list(dict.fromkeys([*keep.techStack, *rem.techStack]))[:20]
        keep.liveUrl = keep.liveUrl or rem.liveUrl
        keep.repoUrl = keep.repoUrl or rem.repoUrl
        await db.execute(delete(Project).where(Project.id == rem.id))
        await db.commit()
        return {"merged": True, "entityType": "project", "keptId": keep.id}

    keep_e = (
        await db.execute(select(Experience).where(Experience.id == payload.keepId))
    ).scalar_one_or_none()
    rem_e = (
        await db.execute(select(Experience).where(Experience.id == payload.removeId))
    ).scalar_one_or_none()
    if not keep_e or not rem_e:
        raise HTTPException(status_code=404, detail="Experience record not found.")
    keep_e.highlights = list(dict.fromkeys([*keep_e.highlights, *rem_e.highlights]))[:20]
    keep_e.techStack = list(dict.fromkeys([*keep_e.techStack, *rem_e.techStack]))[:30]
    keep_e.companyUrl = keep_e.companyUrl or rem_e.companyUrl
    await db.execute(delete(Experience).where(Experience.id == rem_e.id))
    await db.commit()
    return {"merged": True, "entityType": "experience", "keptId": keep_e.id}


# ---------------------------------------------------------------------------
# Admin Resume Auto-Sync
# ---------------------------------------------------------------------------


@router.get("/api/admin/resume")
async def admin_list_resumes(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    resumeId: str | None = Query(default=None),
) -> dict[str, Any]:
    versions = (
        (await db.execute(select(ResumeDocument).order_by(ResumeDocument.version.desc())))
        .scalars()
        .all()
    )
    serialized = [_serialize_resume_meta(v) for v in versions]
    target = (
        next((v for v in versions if resumeId and v.id == resumeId), None)
        or next((v for v in versions if v.isActive), None)
        or (versions[0] if versions else None)
    )
    diff = await compute_resume_portfolio_diff(db, target.parsedJson) if target else None
    return {
        "versions": serialized,
        "selectedResume": _serialize_resume_meta(target) if target else None,
        "diff": diff,
    }


class ResumeFromDrivePayload(BaseModel):
    fileId: str = Field(min_length=1, max_length=256)
    setActive: bool = False


async def _persist_uploaded_resume(
    db: AsyncSession,
    redis_client: Any,
    pdf_bytes: bytes,
    file_name: str,
    mime_type: str,
    activate: bool,
) -> dict[str, Any]:
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Please select a PDF file to upload.")
    if len(pdf_bytes) > MAX_RESUME_PDF_BYTES:
        raise HTTPException(status_code=400, detail="Resume PDF must be 8 MB or smaller.")
    if not pdf_bytes.startswith(b"%PDF-") and not file_name.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only valid PDF files are supported.")

    try:
        parsed_json = await parse_resume_pdf_with_gemini(db, pdf_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    summary_text = build_resume_summary_text(parsed_json)

    max_ver = (await db.execute(select(func.max(ResumeDocument.version)))).scalar_one() or 0
    next_version = int(max_ver) + 1
    b2_key: str | None = None
    stored_bytes: bytes | None = None

    b2_cfg = await resolve_b2_settings(db)
    if b2_cfg is not None:
        b2_key = build_resume_b2_key(next_version)
        try:
            await upload_b2_bytes(b2_cfg, b2_key, pdf_bytes, "application/pdf")
        except (BotoCoreError, ClientError, OSError) as exc:
            logger.exception("B2 resume upload failed for version %s", next_version)
            raise HTTPException(
                status_code=502,
                detail=f"Failed to upload resume PDF to Backblaze B2: {exc}",
            ) from exc
    else:
        stored_bytes = pdf_bytes

    if activate:
        await db.execute(update(ResumeDocument).values(isActive=False))

    doc = ResumeDocument(
        version=next_version,
        fileName=file_name or "resume.pdf",
        mimeType=mime_type or "application/pdf",
        fileSize=len(pdf_bytes),
        fileBytes=stored_bytes,
        b2ObjectKey=b2_key,
        parsedJson=parsed_json,
        summaryText=summary_text,
        isActive=activate,
    )
    db.add(doc)
    await db.commit()
    await db.refresh(doc)

    if activate:
        try:
            await embed_resume_to_brain(db, doc)
        except Exception as exc:
            logger.warning("Failed to embed resume v%s into Brain: %s", doc.version, exc)
            await db.rollback()

    profile_hydrated: dict[str, Any] | None = None
    try:
        profile_hydrated = await hydrate_candidate_profile_from_resume(
            db,
            parsed_json,
            redis_client,
        )
    except Exception as exc:
        logger.warning("Failed to hydrate candidate profile from resume v%s: %s", doc.version, exc)
        await db.rollback()

    try:
        diff = await compute_resume_portfolio_diff(db, parsed_json)
    except Exception as exc:
        logger.warning("Failed to compute resume diff for v%s: %s", doc.version, exc)
        diff = {"projects": [], "experiences": [], "skills": []}

    return {"resume": _serialize_resume_meta(doc), "diff": diff, "applyProfile": profile_hydrated}


@router.post("/api/admin/resume/upload")
async def admin_upload_resume(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
    setActive: Annotated[str, Form()] = "false",
) -> dict[str, Any]:
    pdf_bytes = await file.read()
    return await _persist_uploaded_resume(
        db=db,
        redis_client=get_redis(request),
        pdf_bytes=pdf_bytes,
        file_name=file.filename or "resume.pdf",
        mime_type=file.content_type or "application/pdf",
        activate=setActive.lower() == "true",
    )


@router.post("/api/admin/resume/from-drive")
async def admin_upload_resume_from_drive(
    payload: ResumeFromDrivePayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    file_id = payload.fileId.strip()
    redis_client = get_redis(request)
    safe_id = quote(file_id, safe="")
    try:
        meta_res = await google_authorized_fetch(
            db,
            redis_client,
            "GET",
            f"https://www.googleapis.com/drive/v3/files/{safe_id}?fields=id,name,mimeType,size",
        )
    except GoogleAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not meta_res.is_success:
        raise HTTPException(
            status_code=400,
            detail=f"Unable to read Google Drive file metadata (HTTP {meta_res.status_code}).",
        )
    meta = meta_res.json()
    drive_name = str(meta.get("name") or "resume.pdf").strip()
    drive_mime = str(meta.get("mimeType") or "").strip()

    if drive_mime == "application/vnd.google-apps.document":
        download_url = (
            f"https://www.googleapis.com/drive/v3/files/{safe_id}/export?mimeType=application/pdf"
        )
        file_name = drive_name if drive_name.lower().endswith(".pdf") else f"{drive_name}.pdf"
    elif drive_mime == "application/pdf" or drive_name.lower().endswith(".pdf"):
        download_url = f"https://www.googleapis.com/drive/v3/files/{safe_id}?alt=media"
        file_name = drive_name if drive_name.lower().endswith(".pdf") else f"{drive_name}.pdf"
    else:
        raise HTTPException(
            status_code=400,
            detail="Only PDF files and Google Docs can be imported as resumes.",
        )

    try:
        file_res = await google_authorized_fetch(db, redis_client, "GET", download_url)
    except GoogleAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not file_res.is_success:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to download file from Google Drive (HTTP {file_res.status_code}).",
        )

    return await _persist_uploaded_resume(
        db=db,
        redis_client=redis_client,
        pdf_bytes=file_res.content,
        file_name=file_name,
        mime_type="application/pdf",
        activate=payload.setActive,
    )


@router.post("/api/admin/resume/{resume_id}/activate")
async def admin_activate_resume(
    resume_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    target = (
        await db.execute(select(ResumeDocument).where(ResumeDocument.id == resume_id))
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Resume version not found.")

    await db.execute(
        update(ResumeDocument).where(ResumeDocument.id != resume_id).values(isActive=False)
    )
    target.isActive = True
    await db.commit()
    await db.refresh(target)
    await embed_resume_to_brain(db, target)
    profile_hydrated = None
    if isinstance(target.parsedJson, dict):
        profile_hydrated = await hydrate_candidate_profile_from_resume(
            db,
            target.parsedJson,
            getattr(request.app.state, "redis", None),
        )
    return {
        "success": True,
        "resume": _serialize_resume_meta(target),
        "applyProfile": profile_hydrated,
    }


@router.post("/api/admin/resume/{resume_id}/sync")
async def admin_sync_resume(
    resume_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    target = (
        await db.execute(select(ResumeDocument).where(ResumeDocument.id == resume_id))
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Resume version not found.")
    counts = await apply_resume_portfolio_sync(db, target.parsedJson, body)
    return {"success": True, "synced": counts}
