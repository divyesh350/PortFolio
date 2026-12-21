"""JARVIS artifacts."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import resolve_account_scope
from app.db.models.skills_artifacts import JarvisArtifact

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
    admin: SignedInAdmin,
    db: DatabaseSession,
    archived: bool = False,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    scope = resolve_account_scope(admin)
    query = (
        select(JarvisArtifact)
        .where(
            JarvisArtifact.tenantId == scope.tenant_id,
            JarvisArtifact.ownerId == scope.owner_id,
            JarvisArtifact.isArchived == archived,
        )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    artifact = JarvisArtifact(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    artifact = (
        await db.execute(
            select(JarvisArtifact).where(
                JarvisArtifact.id == artifact_id,
                JarvisArtifact.tenantId == scope.tenant_id,
                JarvisArtifact.ownerId == scope.owner_id,
            )
        )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    artifact = (
        await db.execute(
            select(JarvisArtifact).where(
                JarvisArtifact.id == artifact_id,
                JarvisArtifact.tenantId == scope.tenant_id,
                JarvisArtifact.ownerId == scope.owner_id,
            )
        )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    scope = resolve_account_scope(admin)
    artifact = (
        await db.execute(
            select(JarvisArtifact).where(
                JarvisArtifact.id == artifact_id,
                JarvisArtifact.tenantId == scope.tenant_id,
                JarvisArtifact.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    await db.delete(artifact)
    await db.commit()
    return {"success": True}
