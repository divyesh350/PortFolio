"""Telegram /skills and /skill deep-link helpers for paired tenants."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import set_current_tenant_id
from app.db.models.skills_artifacts import JarvisSkill
from app.db.models.telegram import TelegramLink


async def format_skill_list(db: AsyncSession, tenant_id: str) -> str:
    set_current_tenant_id(tenant_id)
    rows = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(JarvisSkill.tenantId == tenant_id, JarvisSkill.isPinnedToDeck.is_(True))
                .order_by(JarvisSkill.name.asc())
                .limit(12)
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return "No pinned skills. Open Command Center to add skills."
    lines = [f"• /skill {s.slug}" for s in rows]
    return "Pinned skills:\n" + "\n".join(lines)


def artifact_deep_link(*, tenant_id: str, artifact_id: str) -> str:
    settings = get_settings()
    host = settings.app_host.strip() or "jarvis.mezudion.com"
    if tenant_id == "default":
        host = settings.hq_host.strip() or "hq.mezudion.com"
        return f"https://{host}/hq?mode=personal&artifact={artifact_id}"
    return f"https://{host}/admin?artifact={artifact_id}"


async def resolve_link(db: AsyncSession, chat_id: str) -> TelegramLink | None:
    return (
        await db.execute(
            select(TelegramLink).where(
                TelegramLink.chatId == chat_id, TelegramLink.status == "active"
            )
        )
    ).scalar_one_or_none()
