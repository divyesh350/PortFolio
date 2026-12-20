"""Cms projects."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Response,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.cms_routes.shared import ReorderPayload
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    Project,
)
from app.db.session import get_db_session
from app.services.resume_service import (
    compute_content_hash,
    slugify,
)

router = APIRouter()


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
