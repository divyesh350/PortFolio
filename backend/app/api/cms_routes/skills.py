"""Cms skills."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    SkillGroup,
    SkillMarqueeRow,
)
from app.db.session import get_db_session

router = APIRouter()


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
