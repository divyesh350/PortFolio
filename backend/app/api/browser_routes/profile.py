"""Browser profile."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import ProgrammingError

from app.api.browser_routes.shared import logger
from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.auth import get_current_admin
from app.core.security import AdminSessionPayload
from app.core.test_window import tester
from app.core.utils import account_context
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
    serialize_candidate_profile,
)

router = APIRouter()


@router.post("/candidate-profile/resume")
async def preview_resume(
    file: UploadFile,
    _: SignedInAdmin,
    db: DatabaseSession,
    consentExternalProcessing: Annotated[bool, Form()] = False,
) -> dict[str, Any]:
    if not consentExternalProcessing:
        raise HTTPException(
            400,
            "Confirm external processing consent before submitting a résumé for AI review.",
        )
    from app.services.career_resume import LIMIT, review_resume

    return await review_resume(db, await file.read(LIMIT + 1))


async def profile_identity(
    request: Request, admin: Annotated[AdminSessionPayload | None, Depends(get_current_admin)]
) -> AsyncIterator[AdminSessionPayload]:
    if admin:
        if request.query_params.get("workspace") == "test":
            raise HTTPException(403, "Use a separate browser for testing.")
        yield admin
        return
    session = await tester(request)
    if not session:
        raise HTTPException(401, "Unauthorized")
    with account_context(session.tenant_id, session.sub):
        yield session


ProfileUser = Annotated[AdminSessionPayload, Depends(profile_identity)]


@router.get("/candidate-profile")
async def get_candidate_profile(
    _: ProfileUser,
    db: DatabaseSession,
) -> dict[str, Any]:
    try:
        prof = await get_or_create_candidate_profile(db)
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) not in {"42703", "42P01"}:
            raise
        logger.error(
            "Candidate profile schema incomplete. Check Prisma migrations on the active database."
        )
        raise HTTPException(503, "Candidate profile requires a database migration.") from exc
    return serialize_candidate_profile(prof)


class CandidateProfileUpdate(BaseModel):
    fullName: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    linkedinUrl: str | None = None
    githubUrl: str | None = None
    portfolioUrl: str | None = None
    yearsExperience: int | None = Field(default=None, ge=0, le=2_147_483_647)
    currentTitle: str | None = None
    noticePeriod: str | None = None
    expectedSalary: str | None = None
    workAuthorization: str | None = None
    targetRoles: list[str] = Field(default_factory=list)
    preferredLocations: list[str] = Field(default_factory=list)
    workModes: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    targetSalaryMin: int | None = Field(default=None, ge=0, le=2_147_483_647)
    targetSalaryCurrency: str = "INR"
    customAnswersJson: dict[str, Any] | None = None
    version: int = Field(default=1, ge=1)

    @field_validator("targetRoles", "preferredLocations", "workModes", "skills", mode="before")
    @classmethod
    def split_preferences(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return value

    @field_validator("yearsExperience", "targetSalaryMin", mode="before")
    @classmethod
    def normalize_number(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("Enter a whole number")
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("targetSalaryMin", mode="before")
    @classmethod
    def allow_grouped_salary(cls, value: Any) -> Any:
        if isinstance(value, str) and re.fullmatch(
            r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,2}(?:,[0-9]{2})+,[0-9]{3})",
            value.strip(),
        ):
            return value.replace(",", "")
        return value


@router.put("/candidate-profile")
async def update_candidate_profile(
    payload: CandidateProfileUpdate,
    _: ProfileUser,
    db: DatabaseSession,
) -> dict[str, Any]:
    prof = await get_or_create_candidate_profile(db, for_update=True)
    if prof.version != payload.version:
        raise HTTPException(
            status_code=409,
            detail="Profile has been modified by another session. Please refresh and try again.",
        )
    for field, value in payload.model_dump(exclude_unset=True, exclude={"version"}).items():
        setattr(prof, field, value)
    prof.version += 1
    saved = serialize_candidate_profile(prof)
    await db.commit()
    return saved
