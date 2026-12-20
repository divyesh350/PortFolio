"""Cms content."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    Experience,
    Project,
)
from app.db.session import get_db_session

router = APIRouter()


class MergeContentPayload(BaseModel):
    entityType: Literal["project", "experience"]
    keepId: str = Field(min_length=1)
    removeId: str = Field(min_length=1)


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
