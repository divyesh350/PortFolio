"""Router-first Second Brain: JARVIS.md + 00-Routers/*.md generator."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import (
    get_current_tenant_id,
    redis_delete,
    redis_get_str,
    redis_set_str,
)
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import LifeGoal, WorkspaceProject
from app.db.models.skills_artifacts import JarvisSkill
from app.obsidian.vault_service import resolve_tenant_vault_root
from app.skills.path_jail import resolve_jailed_path

logger = logging.getLogger(__name__)

ROUTER_CACHE_TTL = 900
DOMAIN_FILES = (
    ("career", "Career"),
    ("finance", "Finance"),
    ("life-os", "Life OS"),
    ("skills", "Skills"),
    ("projects", "Projects"),
    ("dossier", "Dossier"),
)


def router_cache_key(tenant_id: str) -> str:
    return f"t:{tenant_id}:jarvis:vault:router:v1"


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    tmp.replace(path)


async def invalidate_router_cache(tenant_id: str, *, redis_client: Redis | None = None) -> None:
    try:
        await redis_delete(redis_client, router_cache_key(tenant_id))
    except Exception:
        logger.debug("router cache invalidate skipped", exc_info=True)


async def rebuild_vault_routers(
    db: AsyncSession,
    *,
    tenant_id: str | None = None,
    redis_client: Redis | None = None,
) -> dict[str, str]:
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    settings = (
        await db.execute(select(JarvisSettings).where(JarvisSettings.tenantId == tid))
    ).scalar_one_or_none()
    if settings and not settings.vaultRouterEnabled:
        return {}

    root = resolve_tenant_vault_root(get_settings().obsidian_vault_path, tid)
    routers_dir = root / "00-Routers"
    routers_dir.mkdir(parents=True, exist_ok=True)

    skills = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(JarvisSkill.tenantId == tid, JarvisSkill.isPinnedToDeck.is_(True))
                .limit(40)
            )
        )
        .scalars()
        .all()
    )

    goals = (
        (
            await db.execute(
                select(LifeGoal)
                .where(LifeGoal.tenantId == tid, LifeGoal.status == "active")
                .limit(12)
            )
        )
        .scalars()
        .all()
    )

    projects = (
        (
            await db.execute(
                select(WorkspaceProject)
                .where(WorkspaceProject.tenantId == tid, WorkspaceProject.isActive.is_(True))
                .limit(12)
            )
        )
        .scalars()
        .all()
    )

    written: dict[str, str] = {}
    now = datetime.now(UTC).date().isoformat()

    for slug, label in DOMAIN_FILES:
        lines = [
            f"# {label} Router",
            "",
            f"_Updated {now}_",
            "",
            "## Canonical links",
        ]
        if slug == "skills":
            for sk in skills:
                lines.append(f"- [[90-Skills/{sk.slug}/SKILL.md|{sk.name}]]")
        elif slug == "life-os":
            for g in goals:
                lines.append(f"- Goal: **{g.title}**")
            for p in projects:
                lines.append(f"- Project: **{p.title}**")
        elif slug == "dossier":
            lines.append("- [[99-JARVIS/Dossier/Latest|Latest Dossier]]")
        else:
            lines.append(f"- Browse `/{slug}` domain notes in Obsidian.")
        body = "\n".join(lines) + "\n"
        rel = f"00-Routers/{slug}.md"
        path = resolve_jailed_path(rel, tenant_id=tid)
        _atomic_write(path, body)
        written[rel] = body

    root_lines = [
        "# JARVIS Router Index",
        "",
        "One-hop routing table for LangGraph specialists.",
        "",
        "| Domain | Router |",
        "| --- | --- |",
    ]
    for slug, label in DOMAIN_FILES:
        root_lines.append(f"| {label} | [[00-Routers/{slug}.md]] |")

    root_lines.extend(
        [
            "",
            "## Active skills",
        ]
    )
    for sk in skills[:12]:
        root_lines.append(f"- /{sk.slug} → [[90-Skills/{sk.slug}/SKILL.md]]")

    root_md = "\n".join(root_lines)[:3200]
    jarvis_path = resolve_jailed_path("JARVIS.md", tenant_id=tid)
    _atomic_write(jarvis_path, root_md + "\n")
    written["JARVIS.md"] = root_md

    try:
        await redis_set_str(
            redis_client, router_cache_key(tid), root_md[:4000], ex=ROUTER_CACHE_TTL
        )
    except Exception:
        logger.debug("router cache set skipped", exc_info=True)

    return written


async def load_router_context(
    db: AsyncSession,
    *,
    tenant_id: str,
    redis_client: Redis | None = None,
) -> str:
    cached = await redis_get_str(redis_client, router_cache_key(tenant_id))
    if cached:
        return cached[:3200]
    written = await rebuild_vault_routers(db, tenant_id=tenant_id)
    return (written.get("JARVIS.md") or "")[:3200]
