"""
File: job_workflow.py
Description: Intelligent Job Discovery, Explainable Suitability Ranking, Draft
             Preparation, and Persistent Application Tracker for JARVIS.

Responsibilities:
    - Inspect `CandidateApplyProfile` + active `ResumeDocument` to verify
      completeness and ask for missing essential details cleanly.
    - Discover relevant jobs across supported ATS boards (Lever, Greenhouse, Ashby)
      and deduplicate reliably via canonical URL & `dedupeHash`.
    - Rank jobs transparently against verified candidate skills, target roles,
      experience, work modes, and preferred locations (`matchScore` + reasons).
    - Generate reviewable application drafts (`draftAnswersJson`, `coverNote`)
      solely from verified profile/resume data (zero fabrication).
    - Persist lifecycle state, history, and follow-up timestamps in `JobApplication`.

Dependencies:
    - sqlalchemy
    - app.services.research_tools
    - app.services.candidate_profile

Used by:
    - app.services.orchestrator
    - app.api.browser
    - app.api.jarvis

Author: Divyesh
Created: 2026-12-17
"""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import owned, resolve_account_scope
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import CandidateApplyProfile, JobApplication
from app.services.ats_sources import enrich_listings
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
    missing_profile_fields,
)
from app.services.research_tools import web_search

ALLOWED_JOB_HOSTS = (
    "jobs.lever.co",
    "boards.greenhouse.io",
    "job-boards.greenhouse.io",
    "jobs.ashbyhq.com",
)

VALID_APPLICATION_STATUSES = frozenset(
    {
        "discovered",
        "saved",
        "drafting",
        "awaiting_approval",
        "submitted",
        "interview",
        "offer",
        "rejected",
        "archived",
    }
)


def canonicalize_job_url(url: str) -> tuple[str | None, str, str]:
    """Return `(canonical_url, ats_source, host)` or `(None, '', '')` for unsupported URLs."""
    try:
        u = urlparse(url.strip())
    except ValueError:
        return None, "", ""
    host = (u.hostname or "").lower()
    if (
        u.scheme != "https"
        or u.netloc != host
        or u.username
        or host not in ALLOWED_JOB_HOSTS
        or any(ch in url for ch in " ()<>\n\\")
    ):
        return None, "", ""

    path = u.path.rstrip("/")
    if not path or not re.fullmatch(r"/[\w.-]+(?:/[\w.-]+)*", path):
        return None, "", ""

    if host == "jobs.lever.co":
        parts = path.strip("/").removesuffix("/apply").split("/")
        if len(parts) != 2 or parts[-1] == "apply":
            return None, "", ""
        return f"https://{host}/{parts[0]}/{parts[1]}/apply", "lever", host

    if host in ("boards.greenhouse.io", "job-boards.greenhouse.io"):
        parts = path.strip("/").split("/")
        if len(parts) != 3 or parts[1] != "jobs" or not parts[2].isdigit():
            return None, "", ""
        return f"https://{host}/{parts[0]}/jobs/{parts[2]}", "greenhouse", host

    if host == "jobs.ashbyhq.com":
        parts = path.strip("/").split("/")
        if len(parts) != 2:
            return None, "", ""
        return f"https://{host}/{parts[0]}/{parts[1]}", "ashby", host

    return None, "", ""


def compute_job_dedupe_hash(canonical_url: str | None, company: str, role: str) -> str:
    """Compute stable SHA-256 deduplication key for a job opening."""
    basis = canonical_url or f"{company.strip().lower()}::{role.strip().lower()}"
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()[:32]


def _extract_company_and_role(raw_title: str, canonical_url: str) -> tuple[str, str]:
    clean = re.sub(r"\s+", " ", raw_title or "").strip()
    role = clean
    company = ""
    for sep in (" - ", " | ", " @ ", " at "):
        if sep in clean:
            left, right = clean.split(sep, 1)
            if sep == " @ " or sep == " at ":
                role, company = left.strip(), right.strip()
            else:
                role, company = left.strip(), right.strip()
            break
    if not company:
        parts = urlparse(canonical_url).path.strip("/").split("/")
        if parts:
            company = parts[0].replace("-", " ").title()
    return (company[:100] or "Company", role[:140] or "Engineering Role")


async def get_active_resume_context(db: AsyncSession) -> dict[str, Any]:
    """Load scoped active resume metadata & verified skills cleanly without failing when absent."""
    scope = resolve_account_scope()
    try:
        resume = (
            await db.execute(
                select(ResumeDocument)
                .where(
                    ResumeDocument.isActive.is_(True),
                    ResumeDocument.tenantId == scope.tenant_id,
                    ResumeDocument.ownerId == scope.owner_id,
                )
                .order_by(ResumeDocument.version.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    except Exception:
        resume = None

    if resume is None:
        return {"hasResume": False, "version": None, "skills": [], "summary": ""}

    parsed = resume.parsedJson if isinstance(resume.parsedJson, dict) else {}
    groups = parsed.get("skills") if isinstance(parsed.get("skills"), list) else []
    raw_skills = [
        skill
        for group in groups
        for skill in (
            group["items"]
            if isinstance(group, dict) and isinstance(group.get("items"), list)
            else [group]
        )
        if isinstance(skill, str)
    ]
    skills = [str(s).strip() for s in raw_skills if str(s).strip()]
    return {
        "hasResume": True,
        "version": resume.version,
        "fileName": resume.fileName,
        "skills": skills,
        "summary": str(resume.summaryText or parsed.get("summary") or "")[:600],
    }


async def assess_candidate_readiness(db: AsyncSession) -> dict[str, Any]:
    """Evaluate profile + preferences + resume completeness before job discovery/apply."""
    profile = await get_or_create_candidate_profile(db)
    resume_ctx = await get_active_resume_context(db)
    missing_core = missing_profile_fields(profile)
    missing_prefs: list[str] = []
    target_roles = list(getattr(profile, "targetRoles", None) or [])
    if not target_roles and not (profile.currentTitle or "").strip():
        missing_prefs.append("Target Role")
    skills = list(getattr(profile, "skills", None) or []) or list(resume_ctx["skills"])
    if not skills:
        missing_prefs.append("Key Skills")
    # Profile-based drafts do not require publishing a portfolio PDF.
    # Check for missing preference fields
    preferred_locations = list(getattr(profile, "preferredLocations", None) or [])
    if not preferred_locations and not (profile.location or "").strip():
        missing_prefs.append("Preferred Location")
    work_modes = list(getattr(profile, "workModes", None) or [])
    if not work_modes:
        missing_prefs.append("Work Mode")

    return {
        "profile": profile,
        "resume": resume_ctx,
        "skills": skills,
        "targetRoles": target_roles or ([profile.currentTitle] if profile.currentTitle else []),
        "preferredLocations": preferred_locations
        or ([profile.location] if profile.location else []),
        "workModes": work_modes or ["remote", "hybrid", "onsite"],
        "missingCoreFields": missing_core,
        "missingPreferenceFields": missing_prefs,
        "readyForDiscovery": not missing_core,
        "readyForDrafting": not missing_core and not missing_prefs,
    }


def score_job_match(
    *,
    role: str,
    company: str,
    snippet: str,
    location: str | None,
    work_mode: str | None,
    readiness: dict[str, Any],
    posted: datetime | None = None,
    salary: str | None = None,
) -> tuple[int, list[str]]:
    """Compute explainable 0-100 suitability score and grounded match reasons."""
    haystack = f"{role} {company} {snippet} {location or ''}".lower()
    score = 35  # baseline for supported verified ATS listing
    reasons: list[str] = []

    target_roles = [
        str(r).strip().lower() for r in readiness.get("targetRoles") or [] if str(r).strip()
    ]
    role_hits = [
        r for r in target_roles if any(tok in haystack for tok in r.split() if len(tok) > 2)
    ]
    if role_hits:
        score += 22
        reasons.append(f"Aligns with target role ({role_hits[0]})")

    skills = [str(s).strip() for s in readiness.get("skills") or [] if str(s).strip()]
    matched_skills = [s for s in skills if re.search(rf"\b{re.escape(s.lower())}\b", haystack)]
    if matched_skills:
        skill_pts = min(28, 7 * len(matched_skills))
        score += skill_pts
        reasons.append(f"Matches profile skills: {', '.join(matched_skills[:5])}")
    else:
        reasons.append("No profile skills confirmed in the listing excerpt")

    pref_locs = [
        str(loc).strip().lower()
        for loc in readiness.get("preferredLocations") or []
        if str(loc).strip()
    ]
    if work_mode == "remote" or "remote" in haystack:
        if "remote" in [m.lower() for m in readiness.get("workModes") or ["remote"]]:
            score += 10
            reasons.append("Supports remote work preference")
    elif pref_locs and any(loc in haystack for loc in pref_locs):
        score += 10
        reasons.append("Matches preferred location")

    if posted is None:
        reasons.append("Posting date unavailable")
    else:
        published = posted if posted.tzinfo else posted.replace(tzinfo=UTC)
        if datetime.now(UTC) - published > timedelta(days=45):
            score -= 15
            reasons.append("Posted over 45 days ago. Check that applications are still open.")
    reasons.append(f"Listed compensation: {salary[:150]}" if salary else "Compensation not listed")
    return min(98, max(20, score)), reasons


def serialize_job_application(row: JobApplication) -> dict[str, Any]:
    """Serialize `JobApplication` for API, chat cards, and UI."""
    return {
        "id": row.id,
        "company": row.company,
        "role": row.role,
        "source": row.source,
        "jobUrl": row.jobUrl,
        "canonicalUrl": row.canonicalUrl,
        "location": row.location,
        "workMode": row.workMode,
        "salaryRange": row.salaryRange,
        "matchScore": row.matchScore,
        "matchReasons": row.matchReasonsJson if isinstance(row.matchReasonsJson, list) else [],
        "missingSkills": [
            r.replace("Missing skill: ", "").strip()
            for r in (row.matchReasonsJson if isinstance(row.matchReasonsJson, list) else [])
            if isinstance(r, str) and r.startswith("Missing skill:")
        ],
        "postingDate": row.postingDate.isoformat() if row.postingDate else None,
        "possiblyStale": (datetime.now(UTC) - row.postingDate) > timedelta(days=45)
        if row.postingDate
        else None,
        "lastCheckedAt": row.lastCheckedAt.isoformat() if row.lastCheckedAt else None,
        "descriptionSnippet": row.descriptionSnippet,
        "draftAnswers": row.draftAnswersJson,
        "coverNote": row.coverNote,
        "resumeVersion": row.resumeVersion,
        "status": row.status,
        "browserSessionId": row.browserSessionId,
        "proposalId": row.proposalId,
        "appliedAt": row.appliedAt.isoformat() if row.appliedAt else None,
        "followUpAt": row.followUpAt.isoformat() if row.followUpAt else None,
        "notes": row.notes,
        "history": row.historyJson if isinstance(row.historyJson, list) else [],
        "createdAt": row.createdAt.isoformat() if row.createdAt else None,
        "updatedAt": row.updatedAt.isoformat() if row.updatedAt else None,
    }


def _append_history(row: JobApplication, event: str, note: str | None = None) -> None:
    history = list(row.historyJson) if isinstance(row.historyJson, list) else []
    history.append(
        {
            "ts": datetime.now(UTC).isoformat(),
            "status": row.status,
            "event": event,
            **({"note": note} if note else {}),
        }
    )
    row.historyJson = history[-40:]


async def discover_and_rank_jobs(
    db: AsyncSession,
    *,
    role_query: str | None = None,
    location_query: str | None = None,
    limit: int = 8,
    compare_resume: bool = False,
) -> dict[str, Any]:
    """
    Check candidate readiness, search ATS sources, deduplicate into `JobApplication`,
    rank with explainable reasons, and return actionable recommendations.
    """
    readiness = await assess_candidate_readiness(db)
    if not (role_query or readiness["targetRoles"] or readiness["profile"].currentTitle):
        return {
            "ok": False,
            "needsInput": True,
            "missingFields": ["role"],
            "reply": "Which role should I search for?",
            "jobs": [],
        }

    profile: CandidateApplyProfile = readiness["profile"]
    if compare_resume:
        resume_skills = readiness["resume"].get("skills") or []
        readiness = {
            **readiness,
            "skills": list(dict.fromkeys([*readiness["skills"], *resume_skills])),
        }
    search_role = (role_query or "").strip() or (
        readiness["targetRoles"][0]
        if readiness["targetRoles"]
        else profile.currentTitle or "Software Engineer"
    )
    search_loc = (location_query or "").strip() or (
        readiness["preferredLocations"][0]
        if readiness["preferredLocations"]
        else profile.location or ""
    )

    # Never put PII (email/phone) into search query
    if re.search(r"@|(?:\d[ .()-]*){7,}", search_role + " " + search_loc):
        return {
            "ok": False,
            "needsInput": True,
            "missingFields": ["role"],
            "reply": "Please specify only target role and location (without contact details).",
            "jobs": [],
        }

    query = (
        f"{search_role} {search_loc} "
        "(site:jobs.lever.co OR site:boards.greenhouse.io OR site:job-boards.greenhouse.io OR site:jobs.ashbyhq.com)"
    ).strip()

    try:
        raw = await web_search(db, query, limit=max(8, min(15, limit * 2)))
    except (RuntimeError, OSError, ValueError, httpx.HTTPError) as exc:
        return {
            "ok": False,
            "needsInput": True,
            "providerUnavailable": True,
            "reply": f"Job search provider is currently unavailable ({type(exc).__name__}). You can paste a direct job URL instead.",
            "jobs": [],
        }

    seen_hashes: set[str] = set()
    ranked_rows: list[JobApplication] = []
    candidates = [
        (r, *canonicalize_job_url(str(r.get("url") or ""))[:2])
        for r in raw.get("results") or []
        if isinstance(r, dict)
    ]
    for item in await enrich_listings(candidates):
        url = str(item.get("url") or "")
        canon, source, _host = canonicalize_job_url(url)
        if not canon:
            continue
        snippet = str(item.get("snippet") or "")[:500]
        company, role = _extract_company_and_role(str(item.get("title") or ""), canon)
        company = str(item.get("company") or company)[:100]
        role = str(item.get("role") or role)[:140]
        dedupe = compute_job_dedupe_hash(canon, company, role)
        if dedupe in seen_hashes:
            continue
        seen_hashes.add(dedupe)

        evidence = f"{role} {snippet}"
        work_mode = str(item.get("workMode") or "").lower() or None
        if not work_mode and re.search(r"\bremote\b", evidence, re.I):
            work_mode = "remote"
        location = str(item.get("location") or "").strip() or None
        salary = str(item.get("salaryRange") or item.get("salary") or "").strip() or None
        score, reasons = score_job_match(
            role=role,
            company=company,
            snippet=snippet,
            location=location,
            work_mode=work_mode,
            readiness=readiness,
            posted=item.get("postingDate"),
            salary=salary,
        )

        if compare_resume:
            hits = [
                skill
                for skill in resume_skills
                if re.search(rf"(?<!\w){re.escape(skill)}(?!\w)", evidence, re.I)
            ]
            reasons.insert(
                0,
                "Résumé skills in listing: " + ", ".join(hits[:6])
                if hits
                else "No matching skills found in this excerpt"
                if resume_skills
                else "Résumé skills unavailable. Profile match only.",
            )

        existing = (
            await db.execute(
                select(JobApplication)
                .where(*owned(JobApplication))
                .where(JobApplication.dedupeHash == dedupe)
            )
        ).scalar_one_or_none()
        if existing is None:
            app_row = JobApplication(
                postingDate=item.get("postingDate"),
                lastCheckedAt=item.get("lastCheckedAt"),
                tenantId=resolve_account_scope().tenant_id,
                ownerId=resolve_account_scope().owner_id,
                company=company,
                role=role,
                source=source,
                jobUrl=canon,
                canonicalUrl=canon,
                dedupeHash=dedupe,
                location=location,
                workMode=work_mode,
                salaryRange=salary,
                matchScore=score,
                matchReasonsJson=reasons,
                descriptionSnippet=snippet or None,
                resumeVersion=readiness["resume"]["version"],
                status="discovered",
            )
            _append_history(app_row, "discovered", f"Matched score {score}/100")
            db.add(app_row)
            ranked_rows.append(app_row)
        else:
            existing.postingDate = item.get("postingDate") or existing.postingDate
            existing.lastCheckedAt = item.get("lastCheckedAt")
            existing.matchScore = score
            existing.matchReasonsJson = reasons
            existing.salaryRange = salary or existing.salaryRange
            existing.location = location or existing.location
            existing.workMode = work_mode or existing.workMode
            if snippet:
                existing.descriptionSnippet = snippet
            ranked_rows.append(existing)

    await db.commit()
    ranked_rows.sort(key=lambda r: r.matchScore, reverse=True)
    top = ranked_rows[:limit]

    if not top:
        return {
            "ok": True,
            "needsInput": True,
            "jobs": [],
            "missingPreferenceFields": readiness["missingPreferenceFields"],
            "missingCoreFields": readiness["missingCoreFields"],
            "reply": (
                f"No matching ATS listings found for '{search_role}'"
                + (f" in {search_loc}" if search_loc else "")
                + ". Try broadening the role/location or paste an application URL."
            ),
        }

    lines = [
        f"Found {len(top)} matching role(s) for {search_role}"
        + (f" in {search_loc}" if search_loc else "")
        + " (ranked by profile & resume match):"
    ]
    for idx, job in enumerate(top, start=1):
        why = "; ".join((job.matchReasonsJson or [])[:2])
        lines.append(
            f"{idx}. **{job.role}** @ {job.company} ({job.matchScore}% match)\n   Why: {why}\n   {job.canonicalUrl}"
        )
    lines.append(
        "\nSay 'apply for the first one' or 'prepare draft for #2' — I will prepare the draft for your approval before submitting."
    )

    return {
        "ok": True,
        "needsInput": False,
        "jobs": [serialize_job_application(j) for j in top],
        "missingPreferenceFields": readiness["missingPreferenceFields"],
        "reply": "\n".join(lines),
    }


async def prepare_job_application_draft(
    db: AsyncSession,
    *,
    job_id: str | None = None,
    job_url: str | None = None,
) -> dict[str, Any]:
    """
    Prepare an editable, verified application draft & cover note for a job
    without fabricating experience and without submitting externally.
    """
    readiness = await assess_candidate_readiness(db)
    profile: CandidateApplyProfile = readiness["profile"]
    missing_core = readiness["missingCoreFields"]
    missing_prefs = readiness["missingPreferenceFields"]
    missing = missing_core + missing_prefs
    if missing:
        return {
            "ok": False,
            "needsInput": True,
            "missingFields": missing,
            "reply": f"Please fill {', '.join(missing)} in Candidate Profile before drafting.",
        }

    job_row: JobApplication | None = None
    if job_id:
        job_row = (
            await db.execute(
                select(JobApplication)
                .where(*owned(JobApplication))
                .where(JobApplication.id == job_id)
            )
        ).scalar_one_or_none()
    elif job_url:
        canon, source, _ = canonicalize_job_url(job_url)
        target_url = canon or job_url.strip()
        dedupe = compute_job_dedupe_hash(target_url, "Custom", target_url)
        job_row = (
            await db.execute(
                select(JobApplication)
                .where(*owned(JobApplication))
                .where(JobApplication.dedupeHash == dedupe)
            )
        ).scalar_one_or_none()
        if job_row is None:
            company, role = _extract_company_and_role("", target_url)
            job_row = JobApplication(
                tenantId=resolve_account_scope().tenant_id,
                ownerId=resolve_account_scope().owner_id,
                company=company,
                role=role,
                source=source or "manual",
                jobUrl=target_url,
                canonicalUrl=target_url,
                dedupeHash=dedupe,
                resumeVersion=readiness["resume"]["version"],
                status="drafting",
            )
            db.add(job_row)

    if job_row is None:
        return {"ok": False, "needsInput": True, "reply": "Specify which job or URL to prepare."}

    if job_row.status not in {"discovered", "saved", "drafting"}:
        return {
            "ok": False,
            "needsInput": True,
            "reply": "Review the tracked application before preparing another draft.",
        }

    verified_answers = {
        "fullName": profile.fullName,
        "email": profile.email,
        "phone": profile.phone,
        "location": profile.location,
        "currentTitle": profile.currentTitle or "",
        "yearsExperience": profile.yearsExperience,
        "linkedinUrl": profile.linkedinUrl or "",
        "githubUrl": profile.githubUrl or "",
        "portfolioUrl": profile.portfolioUrl or "",
        "noticePeriod": profile.noticePeriod or "",
        "expectedSalary": profile.expectedSalary or "",
        "workAuthorization": profile.workAuthorization or "",
    }
    skills_str = ", ".join(readiness["skills"][:8])
    resume_ver = readiness["resume"]["version"]
    cover_note = (
        f"Applying for {job_row.role} at {job_row.company}. "
        + (f"Current role: {profile.currentTitle}. " if profile.currentTitle else "")
        + (f"Core skills from profile/resume: {skills_str}. " if skills_str else "")
        + (f"Portfolio: {profile.portfolioUrl}" if profile.portfolioUrl else "")
    ).strip()

    job_row.draftAnswersJson = {
        "destinationUrl": job_row.canonicalUrl or job_row.jobUrl,
        "company": job_row.company,
        "role": job_row.role,
        "resumeVersion": resume_ver,
        "answers": {k: v for k, v in verified_answers.items() if v not in ("", None)},
        "missingOptional": [
            k
            for k in ("noticePeriod", "expectedSalary", "workAuthorization")
            if not verified_answers.get(k)
        ],
    }
    job_row.coverNote = job_row.coverNote or cover_note
    job_row.resumeVersion = resume_ver
    job_row.status = "drafting"
    _append_history(job_row, "draft_prepared", f"Resume v{resume_ver or 'none'}")
    await db.commit()
    await db.refresh(job_row)
    return {
        "ok": True,
        "job": serialize_job_application(job_row),
        "reply": (
            f"Prepared application draft for **{job_row.role}** @ {job_row.company} using "
            f"verified profile + Resume v{resume_ver or 'N/A'}. Ready to launch assisted fill "
            "or review before submission."
        ),
    }


async def list_tracked_jobs(
    db: AsyncSession,
    *,
    status: str | None = None,
    limit: int = 30,
) -> list[dict[str, Any]]:
    """Return tracked `JobApplication` items ordered by matchScore / recent updates."""
    stmt = (
        select(JobApplication)
        .where(*owned(JobApplication))
        .order_by(desc(JobApplication.updatedAt))
        .limit(max(1, min(100, limit)))
    )
    if status and status in VALID_APPLICATION_STATUSES:
        stmt = stmt.where(JobApplication.status == status)
    rows = (await db.execute(stmt)).scalars().all()
    return [serialize_job_application(r) for r in rows]


async def update_job_status(
    db: AsyncSession,
    *,
    job_id: str,
    status: str | None = None,
    notes: str | None = None,
    follow_up_days: int | None = None,
    follow_up_at: datetime | None = None,
    cover_note: str | None = None,
) -> JobApplication | None:
    """Update job application status, notes, cover note, or follow-up reminder date."""
    row = (
        await db.execute(
            select(JobApplication).where(*owned(JobApplication)).where(JobApplication.id == job_id)
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    if status and status in VALID_APPLICATION_STATUSES and status != row.status:
        row.status = status
        if status == "submitted" and row.appliedAt is None:
            row.appliedAt = datetime.now(UTC)
            if row.followUpAt is None and follow_up_at is None:
                row.followUpAt = datetime.now(UTC) + timedelta(days=5)
        _append_history(row, f"status:{status}", notes)
    elif notes is not None:
        _append_history(row, "note_updated", notes[:120])

    if notes is not None:
        row.notes = notes
    if cover_note is not None:
        row.coverNote = cover_note
    if follow_up_at is not None:
        row.followUpAt = follow_up_at
    elif follow_up_days is not None:
        row.followUpAt = datetime.now(UTC) + timedelta(days=max(1, follow_up_days))
    await db.commit()
    await db.refresh(row)
    return row
