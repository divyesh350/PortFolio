"""
File: candidate_profile.py
Description: Candidate Apply Profile management, non-destructive Resume Auto-Hydration,
             completeness scoring (0-100%), and "Complete with JARVIS" interactive Q&A.

Responsibilities:
    - Maintain the canonical single source of truth `CandidateApplyProfile` row (`id="default"`).
    - Auto-hydrate identity, experience, skills, education, and top project summaries from
      `ResumeDocument.parsedJson` without overwriting user-confirmed CTC/Notice/custom answers.
    - Compute deterministic weighted completeness score (0-100%) and identify missing
      application screening fields in concise 1-2 question batches with quick options.
    - Resolve screening/form questions deterministically from profile fields &
      `customQaOverridesJson`, saving newly answered questions back so nothing is asked twice.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import redis_delete
from app.db.models.cms import ResumeDocument
from app.db.models.v11 import CandidateApplyProfile
from app.services.state_snapshot import invalidate_state_snapshot

DEFAULT_PORTFOLIO_URL = "https://divyesh.mezudion.com"

# Weighted fields totaling 100 points for the 0-100% Readiness Meter
_COMPLETENESS_WEIGHTS: tuple[tuple[str, int], ...] = (
    ("fullName", 6),
    ("email", 6),
    ("phone", 6),
    ("totalExperienceYears", 6),
    ("currentRole", 6),
    ("primarySkills", 6),
    ("highestEducation", 5),
    ("currentCtcInr", 8),
    ("expectedCtcTargetInr", 8),
    ("noticePeriodDays", 8),
    ("currentCity", 6),
    ("preferredLocations", 6),
    ("workMode", 6),
    ("workAuth", 5),
    ("linksJson.linkedin", 4),
    ("linksJson.github", 4),
    ("narrativeBankJson.three_line_pitch", 4),
)

_MISSING_QUESTION_PROMPTS: tuple[dict[str, Any], ...] = (
    {
        "field": "currentCtcInr",
        "question": "What is your current annual CTC in INR (e.g. 1200000 for 12 LPA)?",
        "kind": "number",
        "options": ["800000", "1200000", "1600000", "2000000"],
    },
    {
        "field": "expectedCtcTargetInr",
        "question": "What is your target expected annual CTC in INR (e.g. 1800000)?",
        "kind": "number",
        "options": ["1400000", "1800000", "2400000", "3000000"],
    },
    {
        "field": "noticePeriodDays",
        "question": "What is your official notice period in days?",
        "kind": "number",
        "options": ["0 (Immediate)", "15", "30", "60", "90"],
    },
    {
        "field": "currentCity",
        "question": "Which city are you currently based in?",
        "kind": "text",
        "options": ["Bengaluru", "Pune", "Hyderabad", "Ahmedabad", "Mumbai"],
    },
    {
        "field": "workMode",
        "question": "What is your preferred work mode?",
        "kind": "enum",
        "options": ["remote", "hybrid", "onsite", "any"],
    },
    {
        "field": "workAuth",
        "question": "Are you authorized to work in India without visa sponsorship?",
        "kind": "text",
        "options": ["Indian Citizen (Authorized)", "Work Permit (No Sponsorship Needed)"],
    },
    {
        "field": "phone",
        "question": "What phone number should JARVIS enter on job applications?",
        "kind": "text",
        "options": [],
    },
    {
        "field": "linksJson.linkedin",
        "question": "What is your LinkedIn profile URL?",
        "kind": "text",
        "options": [],
    },
    {
        "field": "linksJson.github",
        "question": "What is your GitHub profile URL?",
        "kind": "text",
        "options": [],
    },
    {
        "field": "narrativeBankJson.reason_for_switch",
        "question": "Briefly, what is your primary reason for looking for a switch?",
        "kind": "text",
        "options": [
            "Seeking high-ownership Full-Stack & AI systems engineering roles",
            "Looking for deeper production GenAI/LangGraph architecture impact",
        ],
    },
)


def _extract_value(profile: CandidateApplyProfile, dotted_field: str) -> Any:
    if "." not in dotted_field:
        return getattr(profile, dotted_field, None)
    parent, key = dotted_field.split(".", 1)
    container = getattr(profile, parent, None)
    if isinstance(container, dict):
        return container.get(key)
    return None


def _is_populated(val: Any) -> bool:
    if val is None:
        return False
    if isinstance(val, str):
        return bool(val.strip())
    if isinstance(val, (list, dict)):
        return len(val) > 0
    return True


def compute_completeness_score(profile: CandidateApplyProfile) -> int:
    """Compute weighted 0-100 readiness score across resume & screening groups."""
    earned = 0
    total = sum(w for _, w in _COMPLETENESS_WEIGHTS)
    for field_path, weight in _COMPLETENESS_WEIGHTS:
        if _is_populated(_extract_value(profile, field_path)):
            earned += weight
    return min(100, max(0, round((earned / total) * 100)))


def get_missing_screening_questions(
    profile: CandidateApplyProfile,
    *,
    batch_size: int = 2,
) -> list[dict[str, Any]]:
    """Return the next 1-2 missing screening questions for 'Complete with JARVIS'."""
    missing: list[dict[str, Any]] = []
    for item in _MISSING_QUESTION_PROMPTS:
        if not _is_populated(_extract_value(profile, item["field"])):
            missing.append(dict(item))
            if len(missing) >= batch_size:
                break
    return missing


def serialize_candidate_profile(profile: CandidateApplyProfile) -> dict[str, Any]:
    """Serialize `CandidateApplyProfile` + missing questions for Preferences & Career UI."""
    links = dict(profile.linksJson or {})
    links.setdefault("portfolio", DEFAULT_PORTFOLIO_URL)
    narrative = dict(profile.narrativeBankJson or {})
    custom_qa = dict(profile.customQaOverridesJson or {})
    score = compute_completeness_score(profile)
    missing = get_missing_screening_questions(profile, batch_size=2)
    return {
        "id": profile.id,
        "fullName": profile.fullName,
        "email": profile.email,
        "totalExperienceYears": profile.totalExperienceYears,
        "currentRole": profile.currentRole,
        "currentCompany": profile.currentCompany,
        "primarySkills": list(profile.primarySkills or []),
        "highestEducation": profile.highestEducation,
        "topProjectsSummary": profile.topProjectsSummary,
        "currentCtcInr": profile.currentCtcInr,
        "expectedCtcMinInr": profile.expectedCtcMinInr,
        "expectedCtcTargetInr": profile.expectedCtcTargetInr,
        "variableBonusNotes": profile.variableBonusNotes,
        "isCtcNegotiable": profile.isCtcNegotiable,
        "noticePeriodDays": profile.noticePeriodDays,
        "isServingNotice": profile.isServingNotice,
        "earliestJoiningDate": profile.earliestJoiningDate,
        "currentCity": profile.currentCity,
        "preferredLocations": list(profile.preferredLocations or []),
        "willingToRelocate": profile.willingToRelocate,
        "workMode": profile.workMode,
        "workAuth": profile.workAuth,
        "requiresVisaSponsorship": profile.requiresVisaSponsorship,
        "phone": profile.phone,
        "linksJson": links,
        "narrativeBankJson": narrative,
        "customQaOverridesJson": custom_qa,
        "completenessScore": score,
        "missingQuestions": missing,
        "updatedAt": profile.updatedAt.isoformat() if profile.updatedAt else None,
    }


async def get_or_create_candidate_profile(db: AsyncSession) -> CandidateApplyProfile:
    """Fetch singleton `CandidateApplyProfile(id='default')`, auto-creating & hydrating if new."""
    profile = (
        await db.execute(select(CandidateApplyProfile).where(CandidateApplyProfile.id == "default"))
    ).scalar_one_or_none()
    if profile is None:
        profile = CandidateApplyProfile(
            id="default",
            linksJson={"portfolio": DEFAULT_PORTFOLIO_URL},
            narrativeBankJson={},
            customQaOverridesJson={},
        )
        db.add(profile)
        active_resume = (
            await db.execute(
                select(ResumeDocument)
                .where(ResumeDocument.isActive.is_(True))
                .order_by(ResumeDocument.version.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if active_resume and isinstance(active_resume.parsedJson, dict):
            apply_resume_json_non_destructive(profile, active_resume.parsedJson)
        profile.completenessScore = compute_completeness_score(profile)
        await db.commit()
        await db.refresh(profile)
    return profile


def apply_resume_json_non_destructive(
    profile: CandidateApplyProfile,
    parsed: dict[str, Any],
) -> None:
    """Refresh auto-hydrated resume fields without overwriting confirmed CTC/Notice/custom answers."""
    if not isinstance(parsed, dict):
        return

    if parsed.get("fullName"):
        profile.fullName = str(parsed["fullName"]).strip()[:120]
    if parsed.get("email"):
        profile.email = str(parsed["email"]).strip()[:160]
    if not profile.phone and parsed.get("phone"):
        profile.phone = str(parsed["phone"]).strip()[:40]
    if not profile.currentCity and parsed.get("location"):
        profile.currentCity = str(parsed["location"]).strip()[:100]

    exp_years = parsed.get("totalExperienceYears")
    if isinstance(exp_years, (int, float)) and exp_years >= 0:
        profile.totalExperienceYears = float(exp_years)

    experiences = [e for e in (parsed.get("experiences") or []) if isinstance(e, dict)]
    current_exp = next((e for e in experiences if e.get("isCurrent")), None) or (
        experiences[0] if experiences else None
    )
    if current_exp:
        if current_exp.get("role"):
            profile.currentRole = str(current_exp["role"]).strip()[:120]
        if current_exp.get("company"):
            profile.currentCompany = str(current_exp["company"]).strip()[:120]

    skills: list[str] = []
    for grp in parsed.get("skills") or []:
        if isinstance(grp, dict):
            skills.extend(
                str(item).strip() for item in (grp.get("items") or []) if str(item).strip()
            )
    if skills:
        profile.primarySkills = list(dict.fromkeys(skills))[:40]

    edu_list = [e for e in (parsed.get("education") or []) if isinstance(e, dict)]
    if edu_list:
        first = edu_list[0]
        deg = str(first.get("degree") or "").strip()
        inst = str(first.get("institution") or "").strip()
        yr = str(first.get("year") or "").strip()
        parts = [p for p in (deg, inst, yr) if p]
        if parts:
            profile.highestEducation = " — ".join(parts)[:240]

    projects = [p for p in (parsed.get("projects") or []) if isinstance(p, dict) and p.get("title")]
    if projects:
        summary_lines = [
            f"{str(p['title']).strip()}: {str(p.get('summary') or '').strip()[:180]}"
            for p in projects[:4]
        ]
        profile.topProjectsSummary = "\n".join(summary_lines)

    # Preserve manually entered links; only fill missing defaults
    links = dict(profile.linksJson or {})
    links.setdefault("portfolio", DEFAULT_PORTFOLIO_URL)
    for proj in projects:
        repo = str(proj.get("repoUrl") or "").strip()
        if repo and "github.com/" in repo and not links.get("github"):
            # Extract profile handle from repo URL if user hasn't set github explicitly
            parts = repo.rstrip("/").split("/")
            if len(parts) >= 4:
                links["github"] = f"https://github.com/{parts[3]}"
            break
    profile.linksJson = links
    profile.completenessScore = compute_completeness_score(profile)


async def hydrate_candidate_profile_from_resume(
    db: AsyncSession,
    parsed: dict[str, Any],
    redis_client: Redis | None = None,
) -> dict[str, Any]:
    """Persist non-destructive resume hydration onto `CandidateApplyProfile`."""
    profile = await get_or_create_candidate_profile(db)
    apply_resume_json_non_destructive(profile, parsed)
    profile.updatedAt = datetime.now(UTC)
    await db.commit()
    await db.refresh(profile)
    await invalidate_state_snapshot(redis_client)
    return serialize_candidate_profile(profile)


def _parse_leading_int(raw: Any) -> int | None:
    if isinstance(raw, (int, float)):
        return int(raw)
    if isinstance(raw, str):
        m = re.search(r"(\d[\d,]*)", raw)
        if m:
            return int(m.group(1).replace(",", ""))
    return None


def _assign_profile_field(profile: CandidateApplyProfile, field: str, val: Any) -> None:
    if field in ("currentCtcInr", "expectedCtcMinInr", "expectedCtcTargetInr", "noticePeriodDays"):
        parsed_num = _parse_leading_int(val)
        if parsed_num is not None:
            setattr(profile, field, max(0, parsed_num))
        return
    if field == "totalExperienceYears":
        if isinstance(val, (int, float)):
            profile.totalExperienceYears = max(0.0, float(val))
        return
    if field in (
        "isCtcNegotiable",
        "isServingNotice",
        "willingToRelocate",
        "requiresVisaSponsorship",
    ):
        if isinstance(val, bool):
            setattr(profile, field, val)
        elif isinstance(val, str):
            setattr(profile, field, val.strip().lower() in ("true", "yes", "1"))
        return
    if field in ("primarySkills", "preferredLocations") and isinstance(val, list):
        setattr(profile, field, [str(x).strip() for x in val if str(x).strip()][:40])
        return
    if field.startswith("linksJson."):
        key = field.split(".", 1)[1]
        links = dict(profile.linksJson or {})
        links[key] = str(val).strip()
        profile.linksJson = links
        return
    if field.startswith("narrativeBankJson."):
        key = field.split(".", 1)[1]
        bank = dict(profile.narrativeBankJson or {})
        bank[key] = str(val).strip()
        profile.narrativeBankJson = bank
        return
    if hasattr(profile, field):
        setattr(profile, field, str(val).strip() if isinstance(val, str) else val)


async def update_candidate_profile(
    db: AsyncSession,
    patch: dict[str, Any],
    redis_client: Redis | None = None,
) -> dict[str, Any]:
    """Update `CandidateApplyProfile` scalar/JSON fields and recompute readiness score."""
    profile = await get_or_create_candidate_profile(db)
    allowed_scalar = {
        "fullName",
        "email",
        "totalExperienceYears",
        "currentRole",
        "currentCompany",
        "primarySkills",
        "highestEducation",
        "topProjectsSummary",
        "currentCtcInr",
        "expectedCtcMinInr",
        "expectedCtcTargetInr",
        "variableBonusNotes",
        "isCtcNegotiable",
        "noticePeriodDays",
        "isServingNotice",
        "earliestJoiningDate",
        "currentCity",
        "preferredLocations",
        "willingToRelocate",
        "workMode",
        "workAuth",
        "requiresVisaSponsorship",
        "phone",
    }
    for key, value in patch.items():
        if key in allowed_scalar:
            _assign_profile_field(profile, key, value)
        elif key == "linksJson" and isinstance(value, dict):
            links = dict(profile.linksJson or {})
            for lk, lv in value.items():
                if lv is not None and str(lv).strip():
                    links[str(lk)] = str(lv).strip()
            profile.linksJson = links
        elif key == "narrativeBankJson" and isinstance(value, dict):
            bank = dict(profile.narrativeBankJson or {})
            for bk, bv in value.items():
                if bv is not None and str(bv).strip():
                    bank[str(bk)] = str(bv).strip()
            profile.narrativeBankJson = bank
        elif key == "customQaOverridesJson" and isinstance(value, dict):
            qa = dict(profile.customQaOverridesJson or {})
            for qk, qv in value.items():
                if qv is not None and str(qv).strip():
                    qa[str(qk).strip()] = str(qv).strip()
            profile.customQaOverridesJson = qa

    profile.completenessScore = compute_completeness_score(profile)
    profile.updatedAt = datetime.now(UTC)
    await db.commit()
    await db.refresh(profile)
    await invalidate_state_snapshot(redis_client)
    await redis_delete(redis_client, "jarvis:hot:profile:v1")
    return serialize_candidate_profile(profile)


async def apply_interview_answers(
    db: AsyncSession,
    answers: dict[str, Any],
    redis_client: Redis | None = None,
) -> dict[str, Any]:
    """Save 'Complete with JARVIS' Q&A responses into CandidateApplyProfile and return next batch."""
    profile = await get_or_create_candidate_profile(db)
    for field_key, raw_answer in answers.items():
        if raw_answer is None or (isinstance(raw_answer, str) and not raw_answer.strip()):
            continue
        if field_key.startswith("custom:"):
            q_label = field_key[len("custom:") :].strip()
            qa = dict(profile.customQaOverridesJson or {})
            qa[q_label] = str(raw_answer).strip()
            profile.customQaOverridesJson = qa
        elif field_key in {m["field"] for m in _MISSING_QUESTION_PROMPTS} or "." in field_key:
            _assign_profile_field(profile, field_key, raw_answer)
        else:
            qa = dict(profile.customQaOverridesJson or {})
            qa[field_key.strip()] = str(raw_answer).strip()
            profile.customQaOverridesJson = qa

    profile.completenessScore = compute_completeness_score(profile)
    profile.updatedAt = datetime.now(UTC)
    await db.commit()
    await db.refresh(profile)
    await invalidate_state_snapshot(redis_client)
    serialized = serialize_candidate_profile(profile)
    return {
        "profile": serialized,
        "nextQuestions": serialized["missingQuestions"],
        "isComplete": len(serialized["missingQuestions"]) == 0,
    }


def resolve_deterministic_field_answer(
    profile: CandidateApplyProfile,
    question_label: str,
) -> str | None:
    """Resolve an application form question deterministically from `CandidateApplyProfile`."""
    q = (question_label or "").strip().lower()
    if not q:
        return None

    custom_qa = profile.customQaOverridesJson or {}
    for saved_q, saved_a in custom_qa.items():
        if str(saved_q).strip().lower() == q or q in str(saved_q).strip().lower():
            return str(saved_a)

    if any(k in q for k in ("full name", "your name", "first and last")):
        return profile.fullName
    if "email" in q:
        return profile.email
    if any(k in q for k in ("phone", "mobile", "contact number")):
        return profile.phone
    if "linkedin" in q:
        return str((profile.linksJson or {}).get("linkedin") or "") or None
    if "github" in q:
        return str((profile.linksJson or {}).get("github") or "") or None
    if any(k in q for k in ("portfolio", "website", "personal site")):
        return str((profile.linksJson or {}).get("portfolio") or DEFAULT_PORTFOLIO_URL)
    if any(k in q for k in ("current ctc", "current salary", "present ctc")):
        return str(profile.currentCtcInr) if profile.currentCtcInr is not None else None
    if any(k in q for k in ("expected ctc", "expected salary", "desired salary")):
        val = profile.expectedCtcTargetInr or profile.expectedCtcMinInr
        return str(val) if val is not None else None
    if "notice period" in q:
        return str(profile.noticePeriodDays) if profile.noticePeriodDays is not None else None
    if any(k in q for k in ("current city", "current location", "city")):
        return profile.currentCity
    if any(k in q for k in ("work mode", "remote", "hybrid", "onsite")):
        return profile.workMode
    if "relocate" in q and profile.willingToRelocate is not None:
        return "Yes" if profile.willingToRelocate else "No"
    if any(k in q for k in ("authorized to work", "work authorization", "visa sponsorship")):
        return profile.workAuth
    if "experience" in q and profile.totalExperienceYears is not None:
        return str(profile.totalExperienceYears)
    if any(k in q for k in ("why switch", "reason for switch", "why are you looking")):
        return str((profile.narrativeBankJson or {}).get("reason_for_switch") or "") or None
    return None
