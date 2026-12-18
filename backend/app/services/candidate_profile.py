"""
File: candidate_profile.py
Description: CandidateApplyProfile persistence and deterministic form-field answer
             matching for Job Applier browser automation.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.jarvis import CandidateApplyProfile


async def get_or_create_candidate_profile(
    db: AsyncSession, *, for_update: bool = False
) -> CandidateApplyProfile:
    """Return singleton `CandidateApplyProfile`, initializing defaults if absent."""
    profile_query = select(CandidateApplyProfile).where(CandidateApplyProfile.id == "singleton")
    if for_update:
        profile_query = profile_query.with_for_update().execution_options(populate_existing=True)
    row = (await db.execute(profile_query)).scalar_one_or_none()
    if row is not None:
        return row
    settings = get_settings()
    await db.execute(
        insert(CandidateApplyProfile)
        .values(
            id="singleton",
            fullName="Divyesh Bakaraniya",
            email=settings.admin_email or "",
            portfolioUrl=f"https://{settings.public_host}" if settings.public_host else None,
        )
        .on_conflict_do_nothing(index_elements=[CandidateApplyProfile.id])
    )
    await db.commit()
    return (await db.execute(profile_query)).scalar_one()


def resolve_deterministic_field_answer(profile: CandidateApplyProfile, label: str) -> str | None:
    """Match a form input's label/placeholder against known candidate profile attributes."""
    low = (label or "").strip().lower()
    if not low or re.search(
        r"\b(?:sponsorship|visa|gender|ethnicity|race|disability|religion|salary|compensation|ctc|authorization|authorisation|eligible|veteran|consent|agree|reference|referee|emergency|manager|supervisor|recruiter)\b",
        low,
    ):
        return None

    custom = profile.customAnswersJson if isinstance(profile.customAnswersJson, dict) else {}
    for key, val in custom.items():
        if str(key).strip().lower() == low and val:
            return str(val)

    if any(k in low for k in ("full name", "your name", "candidate name")) or low == "name":
        return profile.fullName or None
    if "first name" in low and profile.fullName:
        return profile.fullName.split()[0]
    if "last name" in low and profile.fullName and len(profile.fullName.split()) > 1:
        return profile.fullName.split()[-1]
    if "email" in low:
        return profile.email or None
    if any(k in low for k in ("phone", "mobile", "contact number")):
        return profile.phone or None
    if "address" in low or "relocation" in low:
        return None
    if any(k in low for k in ("city", "location")):
        return profile.location or None
    if "linkedin" in low:
        return profile.linkedinUrl
    if "github" in low:
        return profile.githubUrl
    if any(k in low for k in ("portfolio", "website", "personal url")):
        return profile.portfolioUrl
    if (
        low.strip(" *:") in ("years of experience", "total years of experience", "total experience")
        and profile.yearsExperience is not None
    ):
        return str(profile.yearsExperience)
    if any(k in low for k in ("current title", "current role", "job title")):
        return profile.currentTitle
    if "notice" in low:
        return profile.noticePeriod
    return None


def serialize_candidate_profile(profile: CandidateApplyProfile) -> dict[str, Any]:
    return {
        "fullName": profile.fullName,
        "email": profile.email,
        "phone": profile.phone,
        "location": profile.location,
        "linkedinUrl": profile.linkedinUrl,
        "githubUrl": profile.githubUrl,
        "portfolioUrl": profile.portfolioUrl,
        "yearsExperience": profile.yearsExperience,
        "currentTitle": profile.currentTitle,
        "noticePeriod": profile.noticePeriod,
        "expectedSalary": profile.expectedSalary,
        "workAuthorization": profile.workAuthorization,
        "targetRoles": list(getattr(profile, "targetRoles", None) or []),
        "preferredLocations": list(getattr(profile, "preferredLocations", None) or []),
        "workModes": list(getattr(profile, "workModes", None) or ["remote", "hybrid", "onsite"]),
        "skills": list(getattr(profile, "skills", None) or []),
        "targetSalaryMin": getattr(profile, "targetSalaryMin", None),
        "targetSalaryCurrency": getattr(profile, "targetSalaryCurrency", "INR") or "INR",
        "customAnswersJson": profile.customAnswersJson or {},
        "version": profile.version,
    }


def missing_profile_fields(profile: CandidateApplyProfile) -> list[str]:
    missing = [
        label
        for key, label in (
            ("fullName", "Full name"),
            ("currentTitle", "Current title"),
            ("location", "Location"),
        )
        if not (getattr(profile, key, None) or "").strip()
    ]
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", (profile.email or "").strip()):
        missing.append("Email")
    if (
        not re.fullmatch(r"\+?[0-9 ()-]+", (profile.phone or "").strip())
        or not 7 <= len(re.sub(r"\D", "", profile.phone or "")) <= 15
    ):
        missing.append("Phone")
    return missing
