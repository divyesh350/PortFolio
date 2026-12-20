"""Cms experience."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.cms_routes.shared import ReorderPayload
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    Experience,
)
from app.db.session import get_db_session

router = APIRouter()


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
