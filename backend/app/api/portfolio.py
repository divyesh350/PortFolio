"""
File: portfolio.py
Description: Public Portfolio endpoints (no auth required).

Routes:
    - GET /api/portfolio                    - Unified public portfolio data

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.cms import Experience, Project, ResumeDocument, SkillGroup, SkillMarqueeRow
from app.db.session import get_db_session

router = APIRouter(prefix="/api", tags=["portfolio"])


def _serialize_project(p: Project) -> dict[str, Any]:
    return {
        "id": p.id,
        "slug": p.slug,
        "externalKey": p.externalKey,
        "contentHash": p.contentHash,
        "title": p.title,
        "summary": p.summary,
        "techStack": p.techStack,
        "liveUrl": p.liveUrl,
        "repoUrl": p.repoUrl,
        "isFeatured": p.isFeatured,
        "isPublished": p.isPublished,
        "sortOrder": p.sortOrder,
        "createdAt": p.createdAt.isoformat(),
        "updatedAt": p.updatedAt.isoformat(),
    }


def _serialize_experience(e: Experience) -> dict[str, Any]:
    return {
        "id": e.id,
        "externalKey": e.externalKey,
        "highlightsHash": e.highlightsHash,
        "role": e.role,
        "company": e.company,
        "companyUrl": e.companyUrl,
        "location": e.location,
        "employmentType": e.employmentType,
        "period": e.period,
        "isCurrent": e.isCurrent,
        "summary": e.summary,
        "highlights": e.highlights,
        "techStack": e.techStack,
        "isPublished": e.isPublished,
        "sortOrder": e.sortOrder,
        "createdAt": e.createdAt.isoformat(),
        "updatedAt": e.updatedAt.isoformat(),
    }


def _serialize_skill_group(g: SkillGroup) -> dict[str, Any]:
    return {
        "id": g.id,
        "title": g.title,
        "items": g.items,
        "isPublished": g.isPublished,
        "sortOrder": g.sortOrder,
        "createdAt": g.createdAt.isoformat(),
        "updatedAt": g.updatedAt.isoformat(),
    }


def _serialize_marquee_row(r: SkillMarqueeRow) -> dict[str, Any]:
    return {
        "id": r.id,
        "direction": r.direction,
        "shiftPercent": r.shiftPercent,
        "items": r.items,
        "isPublished": r.isPublished,
        "sortOrder": r.sortOrder,
        "createdAt": r.createdAt.isoformat(),
        "updatedAt": r.updatedAt.isoformat(),
    }


@router.get("/portfolio")
async def get_public_portfolio(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Unified public portfolio payload consumed by Next.js thin SSR page."""
    projects = (
        (
            await db.execute(
                select(Project)
                .where(Project.isPublished.is_(True))
                .order_by(Project.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )

    experiences = (
        (
            await db.execute(
                select(Experience)
                .where(Experience.isPublished.is_(True))
                .order_by(Experience.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )

    skill_groups = (
        (
            await db.execute(
                select(SkillGroup)
                .where(SkillGroup.isPublished.is_(True))
                .order_by(SkillGroup.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )

    marquee_rows = (
        (
            await db.execute(
                select(SkillMarqueeRow)
                .where(SkillMarqueeRow.isPublished.is_(True))
                .order_by(SkillMarqueeRow.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )

    active_resume = (
        await db.execute(
            select(ResumeDocument.id).where(ResumeDocument.isActive.is_(True)).limit(1)
        )
    ).scalar_one_or_none()

    return {
        "projects": [_serialize_project(p) for p in projects],
        "experiences": [_serialize_experience(e) for e in experiences],
        "skillGroups": [_serialize_skill_group(g) for g in skill_groups],
        "marqueeRows": [_serialize_marquee_row(r) for r in marquee_rows],
        "hasActiveResume": active_resume is not None,
    }


@router.get("/projects")
async def list_public_projects(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(Project)
                .where(Project.isPublished.is_(True))
                .order_by(Project.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return [_serialize_project(r) for r in rows]


@router.get("/experience")
async def list_public_experiences(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(Experience)
                .where(Experience.isPublished.is_(True))
                .order_by(Experience.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return [_serialize_experience(r) for r in rows]


@router.get("/skills")
async def list_public_skills(
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    groups = (
        (
            await db.execute(
                select(SkillGroup)
                .where(SkillGroup.isPublished.is_(True))
                .order_by(SkillGroup.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    rows = (
        (
            await db.execute(
                select(SkillMarqueeRow)
                .where(SkillMarqueeRow.isPublished.is_(True))
                .order_by(SkillMarqueeRow.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "skillGroups": [_serialize_skill_group(g) for g in groups],
        "marqueeRows": [_serialize_marquee_row(r) for r in rows],
    }
