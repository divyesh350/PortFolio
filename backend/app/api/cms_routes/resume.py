"""Cms resume."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.cms_routes.shared import logger
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import (
    ResumeDocument,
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
    compute_resume_portfolio_diff,
    embed_resume_to_brain,
    parse_resume_pdf_with_gemini,
)

router = APIRouter()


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
