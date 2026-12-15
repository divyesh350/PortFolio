"""
File: cms.py
Description: Admin CMS endpoints for Portfolio management (single-user).

Routes:
    - GET  /api/admin/projects          - List all projects
    - POST /api/admin/projects          - Create project
    - PATCH /api/admin/projects/{id}    - Update project
    - DELETE /api/admin/projects/{id}   - Delete project
    - POST /api/admin/projects/reorder  - Reorder projects
    - GET  /api/admin/experience        - List all experiences
    - POST /api/admin/experience        - Create experience
    - PATCH /api/admin/experience/{id}  - Update experience
    - DELETE /api/admin/experience/{id} - Delete experience
    - POST /api/admin/experience/reorder - Reorder experiences
    - GET  /api/admin/skills/groups     - List skill groups
    - POST /api/admin/skills/groups     - Create skill group
    - PATCH /api/admin/skills/groups/{id} - Update skill group
    - DELETE /api/admin/skills/groups/{id} - Delete skill group
    - GET  /api/admin/skills/marquee    - List marquee rows
    - POST /api/admin/skills/marquee    - Create marquee row
    - PATCH /api/admin/skills/marquee/{id} - Update marquee row
    - DELETE /api/admin/skills/marquee/{id} - Delete marquee row
    - POST /api/admin/content/merge     - Merge content

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    Experience,
    Project,
    ResumeDocument,
    SkillGroup,
    SkillMarqueeRow,
)
from app.db.session import get_db_session
from app.services.b2_storage import (
    build_resume_b2_key,
    resolve_b2_settings,
    upload_b2_bytes,
)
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

router = APIRouter(prefix="/api/admin", tags=["cms"])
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
# Request Models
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


# ---------------------------------------------------------------------------
# Projects CRUD
# ---------------------------------------------------------------------------


@router.get("/projects")
async def admin_list_projects(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (await db.execute(select(Project).order_by(Project.sortOrder.asc()))).scalars().all()
    return [_serialize_project(r) for r in rows]


@router.post("/projects", status_code=201)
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


@router.patch("/projects/{project_id}")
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


@router.delete("/projects/{project_id}")
async def admin_delete_project(
    project_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(Project).where(Project.id == project_id))
    await db.commit()
    return {"success": True}


@router.post("/projects/reorder")
async def admin_reorder_projects(
    payload: ReorderPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    for idx, pid in enumerate(payload.orderedIds):
        await db.execute(update(Project).where(Project.id == pid).values(sortOrder=idx))
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Experience CRUD
# ---------------------------------------------------------------------------


@router.get("/experience")
async def admin_list_experience(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(Experience).order_by(Experience.sortOrder.asc()))).scalars().all()
    )
    return [_serialize_experience(r) for r in rows]


@router.post("/experience", status_code=201)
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


@router.patch("/experience/{exp_id}")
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


@router.delete("/experience/{exp_id}")
async def admin_delete_experience(
    exp_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(Experience).where(Experience.id == exp_id))
    await db.commit()
    return {"success": True}


@router.post("/experience/reorder")
async def admin_reorder_experience(
    payload: ReorderPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    for idx, eid in enumerate(payload.orderedIds):
        await db.execute(update(Experience).where(Experience.id == eid).values(sortOrder=idx))
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Skills CRUD
# ---------------------------------------------------------------------------


@router.get("/skills/groups")
async def admin_list_skill_groups(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(SkillGroup).order_by(SkillGroup.sortOrder.asc()))).scalars().all()
    )
    return [_serialize_skill_group(r) for r in rows]


@router.post("/skills/groups", status_code=201)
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


@router.patch("/skills/groups/{group_id}")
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


@router.delete("/skills/groups/{group_id}")
async def admin_delete_skill_group(
    group_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(SkillGroup).where(SkillGroup.id == group_id))
    await db.commit()
    return {"success": True}


@router.get("/skills/marquee")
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


@router.post("/skills/marquee", status_code=201)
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


@router.patch("/skills/marquee/{row_id}")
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


@router.delete("/skills/marquee/{row_id}")
async def admin_delete_marquee_row(
    row_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(SkillMarqueeRow).where(SkillMarqueeRow.id == row_id))
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Content Merge
# ---------------------------------------------------------------------------


@router.post("/content/merge")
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
# Resume Management
# ---------------------------------------------------------------------------


@router.get("/resume")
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


async def _persist_uploaded_resume(
    db: AsyncSession,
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
        except Exception as exc:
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

    try:
        diff = await compute_resume_portfolio_diff(db, parsed_json)
    except Exception as exc:
        logger.warning("Failed to compute resume diff for v%s: %s", doc.version, exc)
        diff = {"projects": [], "experiences": [], "skills": []}

    return {"resume": _serialize_resume_meta(doc), "diff": diff}


@router.post("/resume/upload")
async def admin_upload_resume(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
    setActive: Annotated[str, Form()] = "false",
) -> dict[str, Any]:
    pdf_bytes = await file.read()
    return await _persist_uploaded_resume(
        db=db,
        pdf_bytes=pdf_bytes,
        file_name=file.filename or "resume.pdf",
        mime_type=file.content_type or "application/pdf",
        activate=setActive.lower() == "true",
    )


@router.post("/resume/{resume_id}/activate")
async def admin_activate_resume(
    resume_id: str,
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
    return {"success": True, "resume": _serialize_resume_meta(target)}


@router.post("/resume/{resume_id}/sync")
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


@router.delete("/resume/{resume_id}")
async def admin_delete_resume(
    resume_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    target = (
        await db.execute(select(ResumeDocument).where(ResumeDocument.id == resume_id))
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Resume version not found.")
    await db.execute(delete(ResumeDocument).where(ResumeDocument.id == resume_id))
    await db.commit()
    return {"success": True}
