"""Account-scoped JarvisSkill lookups used by HTTP, schedules, routers, and Skill Architect."""

from __future__ import annotations

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, owned, resolve_account_scope
from app.db.models.skills_artifacts import JarvisSkill


def owned_skill_select(scope: AccountScope | None = None) -> Select[tuple[JarvisSkill]]:
    resolved = scope or resolve_account_scope()
    return select(JarvisSkill).where(*owned(JarvisSkill, resolved))


async def list_owned_skills(
    db: AsyncSession,
    scope: AccountScope | None = None,
    *,
    pinned_only: bool = False,
    limit: int | None = None,
) -> list[JarvisSkill]:
    stmt = owned_skill_select(scope).order_by(JarvisSkill.createdAt.desc())
    if pinned_only:
        stmt = stmt.where(JarvisSkill.isPinnedToDeck.is_(True))
    if limit is not None:
        stmt = stmt.limit(limit)
    return list((await db.execute(stmt)).scalars().all())


async def load_owned_skill_by_slug(
    db: AsyncSession,
    slug: str,
    scope: AccountScope | None = None,
) -> JarvisSkill | None:
    stmt = owned_skill_select(scope).where(JarvisSkill.slug == slug)
    return (await db.execute(stmt)).scalar_one_or_none()


async def count_owned_skills(db: AsyncSession, scope: AccountScope | None = None) -> int:
    resolved = scope or resolve_account_scope()
    stmt = select(func.count(JarvisSkill.id)).where(*owned(JarvisSkill, resolved))
    return int((await db.execute(stmt)).scalar() or 0)
