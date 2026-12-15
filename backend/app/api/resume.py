"""
File: resume.py
Description: Public Resume download endpoint.

Routes:
    - GET /api/resume                       - Download active resume PDF

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.cms import ResumeDocument
from app.db.session import get_db_session
from app.services.b2_storage import get_b2_bytes, resolve_b2_settings

router = APIRouter(prefix="/api", tags=["resume"])


@router.get("/resume")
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
