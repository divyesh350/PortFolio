"""JarvisArtifact list/detail/preview/pin routes."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_session
from app.services.arms_entitlements import check_pin_micro_app
from app.services.artifact_service import (
    archive_artifact,
    backfill_tenant_artifacts,
    preview_security_headers,
    set_pin_artifact,
)
from app.services.b2_storage import get_b2_bytes, resolve_b2_settings

router = APIRouter(tags=["jarvis-artifacts"])


class PinPayload(BaseModel):
    pinned: bool = True


@router.get("/api/jarvis/artifacts")
async def list_artifacts(
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    q: str | None = None,
    kind: str | None = None,
    limit: int = Query(24, ge=1, le=100),
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    stmt = (
        select(JarvisArtifact)
        .where(JarvisArtifact.tenantId == tid, JarvisArtifact.isArchived.is_(False))
        .order_by(JarvisArtifact.createdAt.desc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).scalars().all()
    items = []
    for row in rows:
        if kind and row.kind != kind:
            continue
        if q and q.lower() not in row.title.lower():
            continue
        items.append(
            {
                "id": row.id,
                "title": row.title,
                "kind": row.kind,
                "sourceType": row.sourceType,
                "summary": row.summary,
                "tags": row.tagsJson or [],
                "isPinnedApp": row.isPinnedApp,
                "createdAt": row.createdAt.isoformat(),
            }
        )
    return {"artifacts": items}


@router.get("/api/jarvis/artifacts/{artifact_id}")
async def get_artifact(
    artifact_id: str,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    row = (
        await db.execute(
            select(JarvisArtifact).where(
                JarvisArtifact.id == artifact_id, JarvisArtifact.tenantId == tid
            )
        )
    ).scalar_one_or_none()
    if not row or row.isArchived:
        raise HTTPException(status_code=404, detail="Artifact not found")
    content = row.contentText
    if not content and row.b2ObjectKey:
        cfg = await resolve_b2_settings(db)
        if cfg:
            raw = await get_b2_bytes(cfg, row.b2ObjectKey)
            content = raw.decode("utf-8", errors="replace") if raw else None
    return {
        "id": row.id,
        "title": row.title,
        "kind": row.kind,
        "sourceType": row.sourceType,
        "summary": row.summary,
        "content": content,
        "b2ObjectKey": row.b2ObjectKey,
        "obsidianPath": row.obsidianPath,
        "isPinnedApp": row.isPinnedApp,
        "createdAt": row.createdAt.isoformat(),
    }


@router.get("/api/jarvis/artifacts/{artifact_id}/preview")
async def preview_artifact(
    artifact_id: str,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> Response:
    detail = await get_artifact(artifact_id, db, _)
    if detail["kind"] not in ("html", "micro_app"):
        raise HTTPException(status_code=400, detail="Preview only for HTML artifacts.")
    body = detail.get("content") or "<html><body>Empty</body></html>"
    return HTMLResponse(content=body, headers=preview_security_headers())


@router.post("/api/jarvis/artifacts/{artifact_id}/pin")
async def pin_artifact(
    artifact_id: str,
    payload: PinPayload,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    pin_gate = await check_pin_micro_app(db, tid, pinning=payload.pinned)
    if not pin_gate.allowed:
        raise HTTPException(status_code=402, detail=pin_gate.reason)
    row = await set_pin_artifact(db, artifact_id, pinned=payload.pinned)
    if not row:
        raise HTTPException(status_code=404, detail="Artifact not found or not pinnable.")
    await db.commit()
    return {"ok": True, "isPinnedApp": row.isPinnedApp}


@router.delete("/api/jarvis/artifacts/{artifact_id}")
async def archive_artifact_route(
    artifact_id: str,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, bool]:
    await archive_artifact(db, artifact_id)
    await db.commit()
    return {"ok": True}


@router.post("/api/jarvis/artifacts/backfill")
async def backfill_artifacts(
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, int]:
    tid = get_current_tenant_id()
    count = await backfill_tenant_artifacts(db, tenant_id=tid)
    await db.commit()
    return {"created": count}
