"""Owner ops artifact preview + skill SSE routes."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_owner
from app.core.security import OwnerSessionPayload
from app.core.utils import get_redis
from app.db.models.owner_ops import OwnerOpsArtifact
from app.db.session import get_db_session
from app.owner.skills_runner import stream_owner_skill_run
from app.services.artifact_service import preview_security_headers

router = APIRouter(prefix="/api/owner", tags=["owner-artifacts"])


@router.get("/artifacts/{artifact_id}/preview")
async def preview_owner_artifact(
    artifact_id: str,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    _ = owner
    row = (
        await db.execute(select(OwnerOpsArtifact).where(OwnerOpsArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not row or row.isArchived:
        raise HTTPException(status_code=404, detail="Artifact not found")
    if row.kind in ("html", "micro_app"):
        body = row.contentText or "<html><body>Empty</body></html>"
    else:
        text = row.contentText or "Empty report"
        body = f"<html><body><pre>{text}</pre></body></html>"
    return HTMLResponse(content=body, headers=preview_security_headers())


@router.post("/skills/{slug}/run")
async def run_owner_skill(
    slug: str,
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    _ = owner
    return StreamingResponse(
        stream_owner_skill_run(db, slug=slug, redis_client=get_redis(request)),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
