"""Browser jobs."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.browser_routes.shared import logger
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.session import get_db_session
from app.services.job_workflow import (
    assess_candidate_readiness,
    discover_and_rank_jobs,
    list_tracked_jobs,
    prepare_job_application_draft,
    serialize_job_application,
    update_job_status,
)

router = APIRouter()


class JobDiscoverRequest(BaseModel):
    role: str | None = None
    location: str | None = None
    limit: int = 8


class JobDraftRequest(BaseModel):
    jobUrl: str | None = None


class JobStatusUpdateRequest(BaseModel):
    status: str | None = None
    notes: str | None = None
    followUpDays: int | None = None
    coverNote: str | None = None


@router.get("/jobs/scout")
@router.put("/jobs/scout")
async def job_scout_settings(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    enabled: bool | None = None,
) -> dict[str, Any]:
    client = getattr(request.app.state, "redis", None)
    if client is None:
        raise HTTPException(status_code=503, detail="Scheduling unavailable")
    key = "jarvis:scout"
    if request.method == "PUT":
        if enabled is None:
            raise HTTPException(status_code=422, detail="Choose enabled or paused")
        await client.set(key, "1" if enabled else "0")
    last = await client.get(f"{key}:last")
    return {
        "enabled": await client.get(key) in ("1", b"1"),
        "last": last.decode() if isinstance(last, bytes) else last,
    }


@router.get("/jobs")
async def list_jobs_endpoint(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status: str | None = None,
    limit: int = 40,
) -> dict[str, Any]:
    """List tracked job applications along with candidate profile/resume readiness."""
    try:
        readiness = await assess_candidate_readiness(db)
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) not in {"42703", "42P01"}:
            raise
        # A missing profile migration must not hide existing tracked jobs.
        await db.rollback()
        logger.error("Job readiness schema incomplete. Check migrations on the active database.")
        return {
            "jobs": await list_tracked_jobs(db, status=status, limit=limit),
            "readiness": None,
            "readinessError": "Profile unavailable. Check database migrations before applying.",
        }
    jobs = await list_tracked_jobs(db, status=status, limit=limit)
    return {
        "jobs": jobs,
        "readiness": {
            "readyForDiscovery": readiness["readyForDiscovery"],
            "readyForDrafting": readiness["readyForDrafting"],
            "missingCoreFields": readiness["missingCoreFields"],
            "missingPreferenceFields": readiness["missingPreferenceFields"],
            "resumeVersion": readiness["resume"]["version"],
            "skills": readiness["skills"],
        },
    }


@router.post("/jobs/discover")
async def discover_jobs_endpoint(
    payload: JobDiscoverRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Discover and explainably rank matching jobs using verified profile and resume."""
    return await discover_and_rank_jobs(
        db,
        role_query=payload.role,
        location_query=payload.location,
        limit=payload.limit,
    )


@router.post("/jobs/{job_id}/draft")
async def draft_job_endpoint(
    job_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Prepare a verified application draft without external submission."""
    return await prepare_job_application_draft(db, job_id=job_id)


@router.post("/jobs/draft-url")
async def draft_job_by_url_endpoint(
    payload: JobDraftRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Prepare an application draft directly from a job URL."""
    return await prepare_job_application_draft(db, job_url=payload.jobUrl)


@router.patch("/jobs/{job_id}")
async def update_job_endpoint(
    job_id: str,
    payload: JobStatusUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Update job status, notes, cover note, or follow-up reminder."""
    row = await update_job_status(
        db,
        job_id=job_id,
        status=payload.status,
        notes=payload.notes,
        follow_up_days=payload.followUpDays,
        cover_note=payload.coverNote,
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Job application not found")
    return serialize_job_application(row)
