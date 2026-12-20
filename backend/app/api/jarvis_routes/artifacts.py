"""Jarvis artifacts."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_session

router = APIRouter()


class ArtifactCreate(BaseModel):
    title: str
    kind: str
    sourceType: str
    sourceRefId: str | None = None
    tagsJson: list[str] = []
    summary: str | None = None
    contentText: str | None = None
    b2ObjectKey: str | None = None
    obsidianPath: str | None = None
    isPinnedApp: bool = False
    isArchived: bool = False


class ArtifactUpdate(BaseModel):
    title: str | None = None
    kind: str | None = None
    tagsJson: list[str] | None = None
    summary: str | None = None
    contentText: str | None = None
    isPinnedApp: bool | None = None
    isArchived: bool | None = None


@router.get("/artifacts")
async def list_artifacts(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    archived: bool = False,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = (
        select(JarvisArtifact)
        .where(JarvisArtifact.isArchived == archived)
        .order_by(desc(JarvisArtifact.createdAt))
        .limit(limit)
    )
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": a.id,
            "title": a.title,
            "kind": a.kind,
            "sourceType": a.sourceType,
            "sourceRefId": a.sourceRefId,
            "tagsJson": a.tagsJson,
            "summary": a.summary,
            "contentText": a.contentText,
            "sizeBytes": a.sizeBytes,
            "b2ObjectKey": a.b2ObjectKey,
            "obsidianPath": a.obsidianPath,
            "isPinnedApp": a.isPinnedApp,
            "isArchived": a.isArchived,
            "createdAt": a.createdAt.isoformat(),
        }
        for a in rows
    ]


@router.post("/artifacts", status_code=201)
async def create_artifact(
    payload: ArtifactCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = JarvisArtifact(
        title=payload.title,
        kind=payload.kind,
        sourceType=payload.sourceType,
        sourceRefId=payload.sourceRefId,
        tagsJson=payload.tagsJson,
        summary=payload.summary,
        contentText=payload.contentText,
        b2ObjectKey=payload.b2ObjectKey,
        obsidianPath=payload.obsidianPath,
        isPinnedApp=payload.isPinnedApp,
        isArchived=payload.isArchived,
    )
    db.add(artifact)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.get("/artifacts/{artifact_id}")
async def get_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return {
        "id": artifact.id,
        "title": artifact.title,
        "kind": artifact.kind,
        "sourceType": artifact.sourceType,
        "sourceRefId": artifact.sourceRefId,
        "tagsJson": artifact.tagsJson,
        "summary": artifact.summary,
        "contentText": artifact.contentText,
        "sizeBytes": artifact.sizeBytes,
        "b2ObjectKey": artifact.b2ObjectKey,
        "obsidianPath": artifact.obsidianPath,
        "isPinnedApp": artifact.isPinnedApp,
        "isArchived": artifact.isArchived,
        "createdAt": artifact.createdAt.isoformat(),
    }


@router.patch("/artifacts/{artifact_id}")
async def update_artifact(
    artifact_id: str,
    payload: ArtifactUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(artifact, field, val)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.delete("/artifacts/{artifact_id}")
async def delete_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    await db.delete(artifact)
    await db.commit()
    return {"success": True}
