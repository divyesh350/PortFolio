"""
File: resume_service.py
Description: Multimodal Gemini 4 Hydrogen resume PDF parser, portfolio CMS diff calculator,
             transactional portfolio sync, and Brain embedding refresher.

Responsibilities:
    - Parse uploaded PDF bytes via Gemini 4 Hydrogen native PDF inlineData REST API.
    - Compute safe diff against Project, Experience, and SkillGroup tables.
    - Apply approved sync selections transactionally while preserving hand-tuned URLs.
    - Embed resume summary & sections into KnowledgeEmbedding (locked gemini-embedding-2 768d).

Dependencies:
    - httpx
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import math
import re
from typing import Any

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import get_http_client, resolve_account_scope
from app.db.models.cms import Experience, Project, ResumeDocument, SkillGroup
from app.db.models.jarvis import KnowledgeEmbedding
from app.services.secrets import resolve_secret

logger = logging.getLogger(__name__)

MAX_RESUME_PDF_BYTES = 8 * 1024 * 1024  # 8 MB
GEMINI_4_MODEL = "gemini-4-hydrogen"
LOCKED_EMBEDDING_MODEL = "gemini-embedding-2"
LOCKED_EMBEDDING_DIMS = 768


def slugify(value: str) -> str:
    """Convert text into URL-safe lowercase slug matching `src/lib/slugify.ts`."""
    cleaned = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return cleaned or "item"


def compute_content_hash(parts: list[str]) -> str:
    """Deterministic SHA-256 hex digest for deduplication."""
    joined = "|".join(p.strip().lower() for p in parts)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()[:24]


class EmbeddingError(RuntimeError):
    """Safe to expose in the index UI. Never include provider payloads."""


async def embed(
    db: AsyncSession, text: str, *, query: bool = False, title: str | None = None
) -> list[float]:
    if not get_settings().allows_private("gemini"):
        raise EmbeddingError("Gemini private access or billing not confirmed")
    key = await resolve_secret(db, "gemini")
    if not key or not text.strip():
        raise EmbeddingError("Missing Gemini key" if not key else "Empty document")
    prefix = "task: search result | query: " if query else f"title: {title or 'none'} | text: "
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{LOCKED_EMBEDDING_MODEL}:embedContent"
    try:
        resp = await get_http_client().post(
            url,
            headers={"x-goog-api-key": key},
            json={
                "model": f"models/{LOCKED_EMBEDDING_MODEL}",
                "content": {"parts": [{"text": prefix + text.strip()[:8000]}]},
                "outputDimensionality": LOCKED_EMBEDDING_DIMS,
            },
            timeout=20,
        )
        if not resp.is_success:
            raise EmbeddingError(f"Gemini HTTP {resp.status_code}")
        values = resp.json()["embedding"]["values"]
        if (
            isinstance(values, list)
            and len(values) == LOCKED_EMBEDDING_DIMS
            and all(isinstance(v, (int, float)) and math.isfinite(v) for v in values)
            and any(values)
        ):
            return [float(v) for v in values]
    except httpx.HTTPError as exc:
        raise EmbeddingError(type(exc).__name__) from None
    except (KeyError, TypeError, ValueError, OverflowError):
        pass
    raise EmbeddingError("Invalid Gemini vector")


async def generate_gemini_embedding(
    db: AsyncSession, text: str, *, query: bool = False
) -> list[float] | None:
    try:
        return await embed(db, text, query=query)
    except EmbeddingError as exc:
        logger.warning("Embedding unavailable: %s", exc)
        return None


async def parse_resume_pdf_with_gemini(db: AsyncSession, pdf_bytes: bytes) -> dict[str, Any]:
    """Parse PDF bytes via Gemini 4 Hydrogen native multimodal inlineData."""
    if not get_settings().allows_private("gemini"):
        raise ValueError("Gemini private access or billing not confirmed")
    api_key = await resolve_secret(db, "gemini")
    if not api_key:
        raise ValueError("GEMINI_API_KEY is required to parse uploaded resume PDFs.")

    prompt = (
        "Extract structured JSON from this resume PDF. Return strictly JSON with keys: "
        "fullName (str), headline (str), email (str|null), phone (str|null), location (str|null), "
        "summary (str), totalExperienceYears (number|null), "
        "skills (list of {category: str, items: list[str]}), "
        "experiences (list of {role: str, company: str, location: str, period: str, "
        "isCurrent: bool, summary: str|null, highlights: list[str], techStack: list[str]}), "
        "projects (list of {title: str, slug: str, summary: str, techStack: list[str], "
        "liveUrl: str|null, repoUrl: str|null}), "
        "education (list of {degree: str, institution: str, year: str|null})."
    )
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_4_MODEL}:generateContent"
    )
    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inlineData": {
                            "mimeType": "application/pdf",
                            "data": base64.b64encode(pdf_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "responseMimeType": "application/json",
            "thinkingConfig": {"thinkingLevel": "HIGH"},
        },
    }
    try:
        client = get_http_client()
        resp = await client.post(url, headers={"x-goog-api-key": api_key}, json=body, timeout=90.0)
    except httpx.HTTPError as exc:
        raise ValueError(f"Gemini resume extraction request failed: {exc}") from exc

    if not resp.is_success:
        raise ValueError(f"Gemini resume extraction failed (HTTP {resp.status_code}).")
    data = resp.json()

    candidates = data.get("candidates") or []
    first_content = (
        (candidates[0].get("content") or {})
        if candidates and isinstance(candidates[0], dict)
        else {}
    )
    parts = first_content.get("parts") or []
    raw_text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
    if raw_text.startswith("```"):
        raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE).strip()
    if not raw_text:
        raise ValueError("Gemini returned empty resume JSON.")
    parsed = json.loads(raw_text)
    if isinstance(parsed, list) and len(parsed) == 1 and isinstance(parsed[0], dict):
        parsed = parsed[0]
    if not isinstance(parsed, dict):
        raise ValueError("Extracted resume payload is not a JSON object.")
    return parsed


def build_resume_summary_text(parsed: dict[str, Any]) -> str:
    """Build concise plain-text summary for ResumeDocument.summaryText & Brain RAG."""
    name = str(parsed.get("fullName") or "Divyesh Bakaraniya")
    headline = str(parsed.get("headline") or "")
    summary = str(parsed.get("summary") or "")
    skills = []
    for group in parsed.get("skills") or []:
        if isinstance(group, dict):
            skills.extend(str(item) for item in (group.get("items") or []))
    return (f"{name} — {headline}\n{summary}\nSkills: {', '.join(skills[:30])}").strip()


async def compute_resume_portfolio_diff(
    db: AsyncSession,
    parsed: dict[str, Any],
) -> dict[str, Any]:
    """Compute non-destructive diff against live Project, Experience, and SkillGroup rows."""
    projects = (await db.execute(select(Project))).scalars().all()
    experiences = (await db.execute(select(Experience))).scalars().all()
    skill_groups = (await db.execute(select(SkillGroup))).scalars().all()

    existing_proj_slugs = {p.slug for p in projects}
    existing_exp_keys = {(e.company.lower(), e.role.lower()) for e in experiences}
    existing_skill_titles = {s.title.lower(): set(s.items) for s in skill_groups}

    proj_diff = []
    for proj in parsed.get("projects") or []:
        if not isinstance(proj, dict) or not proj.get("title"):
            continue
        slug = str(proj.get("slug") or slugify(str(proj["title"])))
        proj_diff.append(
            {
                "action": "update" if slug in existing_proj_slugs else "create",
                "slug": slug,
                "title": proj["title"],
                "summary": proj.get("summary") or "",
                "techStack": proj.get("techStack") or [],
            }
        )

    exp_diff = []
    for exp in parsed.get("experiences") or []:
        if not isinstance(exp, dict) or not exp.get("company"):
            continue
        key = (str(exp["company"]).lower(), str(exp.get("role") or "").lower())
        exp_diff.append(
            {
                "action": "update" if key in existing_exp_keys else "create",
                "company": exp["company"],
                "role": exp.get("role") or "",
                "period": exp.get("period") or "",
            }
        )

    skill_diff = []
    for grp in parsed.get("skills") or []:
        if not isinstance(grp, dict) or not grp.get("category"):
            continue
        cat = str(grp["category"])
        items = [str(x) for x in (grp.get("items") or [])]
        existing_items = existing_skill_titles.get(cat.lower())
        skill_diff.append(
            {
                "action": "update" if existing_items is not None else "create",
                "title": cat,
                "items": items,
                "newItems": [i for i in items if not existing_items or i not in existing_items],
            }
        )

    return {"projects": proj_diff, "experiences": exp_diff, "skills": skill_diff}


async def apply_resume_portfolio_sync(
    db: AsyncSession,
    parsed: dict[str, Any],
    selection: dict[str, Any] | None = None,
) -> dict[str, int]:
    """Upsert selected projects, experiences, and skill groups without wiping manual URLs."""
    sync_projects = (selection or {}).get("syncProjects", True)
    sync_experiences = (selection or {}).get("syncExperiences", True)
    sync_skills = (selection or {}).get("syncSkills", True)
    counts = {"projects": 0, "experiences": 0, "skills": 0}

    if sync_projects:
        for idx, proj in enumerate(parsed.get("projects") or []):
            if not isinstance(proj, dict) or not proj.get("title"):
                continue
            slug = str(proj.get("slug") or slugify(str(proj["title"])))
            existing = (
                await db.execute(select(Project).where(Project.slug == slug))
            ).scalar_one_or_none()
            tech = [str(t) for t in (proj.get("techStack") or ["Python"])][:20]
            summary = str(proj.get("summary") or proj["title"])[:2000]
            if existing is None:
                db.add(
                    Project(
                        slug=slug,
                        title=str(proj["title"])[:120],
                        summary=summary,
                        techStack=tech,
                        liveUrl=proj.get("liveUrl"),
                        repoUrl=proj.get("repoUrl"),
                        sortOrder=idx,
                    )
                )
            else:
                existing.summary = summary
                existing.techStack = tech
                if not existing.liveUrl and proj.get("liveUrl"):
                    existing.liveUrl = proj.get("liveUrl")
                if not existing.repoUrl and proj.get("repoUrl"):
                    existing.repoUrl = proj.get("repoUrl")
            counts["projects"] += 1

    if sync_experiences:
        for idx, exp in enumerate(parsed.get("experiences") or []):
            if not isinstance(exp, dict) or not exp.get("company") or not exp.get("role"):
                continue
            existing = (
                await db.execute(
                    select(Experience).where(
                        Experience.company == str(exp["company"]),
                        Experience.role == str(exp["role"]),
                    )
                )
            ).scalar_one_or_none()
            highlights = [
                str(h) for h in (exp.get("highlights") or ["Key engineering contributions"])
            ]
            tech = [str(t) for t in (exp.get("techStack") or [])]
            if existing is None:
                db.add(
                    Experience(
                        role=str(exp["role"])[:120],
                        company=str(exp["company"])[:160],
                        location=str(exp.get("location") or "India")[:120],
                        period=str(exp.get("period") or "Present")[:80],
                        isCurrent=bool(exp.get("isCurrent", False)),
                        summary=exp.get("summary"),
                        highlights=highlights,
                        techStack=tech,
                        sortOrder=idx,
                    )
                )
            else:
                existing.period = str(exp.get("period") or existing.period)[:80]
                existing.isCurrent = bool(exp.get("isCurrent", existing.isCurrent))
                existing.highlights = highlights
                existing.techStack = tech
            counts["experiences"] += 1

    if sync_skills:
        for idx, grp in enumerate(parsed.get("skills") or []):
            if not isinstance(grp, dict) or not grp.get("category"):
                continue
            title = str(grp["category"])[:120]
            items = [str(i) for i in (grp.get("items") or [])][:30]
            if not items:
                continue
            existing = (
                await db.execute(select(SkillGroup).where(SkillGroup.title == title))
            ).scalar_one_or_none()
            if existing is None:
                db.add(SkillGroup(title=title, items=items, sortOrder=idx))
            else:
                merged = list(dict.fromkeys([*existing.items, *items]))[:30]
                existing.items = merged
            counts["skills"] += 1

    await db.commit()
    return counts


async def embed_resume_to_brain(db: AsyncSession, resume: ResumeDocument) -> int:
    """Embed active resume summary into KnowledgeEmbedding (`isPublic=False`) and supersede old."""
    scope = resolve_account_scope()
    await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == scope.tenant_id,
            KnowledgeEmbedding.ownerId == scope.owner_id,
            KnowledgeEmbedding.sourceType == "resume",
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False, isPublic=False)
    )
    vec = await generate_gemini_embedding(db, resume.summaryText)
    db.add(
        KnowledgeEmbedding(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            title=f"Resume v{resume.version}",
            content=resume.summaryText,
            category="career",
            kind="fact",
            sourceType="resume",
            sourceRef=resume.id,
            b2ObjectKey=resume.b2ObjectKey,
            isPublic=False,
            embeddingModel=LOCKED_EMBEDDING_MODEL,
            dimensions=LOCKED_EMBEDDING_DIMS,
            isActive=True,
            embedding=vec,
        )
    )
    await db.commit()
    return 1
