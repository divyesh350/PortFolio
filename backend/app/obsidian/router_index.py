"""Router-first Second Brain: JARVIS.md + 00-Routers/*.md generator."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from pathlib import Path

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import (
    redis_delete,
    redis_get_str,
    redis_set_str,
)
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import LifeGoal, WorkspaceProject
from app.db.models.skills_artifacts import JarvisSkill
from app.obsidian.vault_service import resolve_safe_vault_path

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


def router_cache_key(tenant_id: str = "default") -> str:
    del tenant_id
    return "jarvis:vault:router:v1"


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    tmp.replace(path)


async def invalidate_router_cache(
    tenant_id: str = "default", *, redis_client: Redis | None = None
) -> None:
    del tenant_id
    try:
        await redis_delete(redis_client, router_cache_key())
    except Exception:
        logger.debug("router cache invalidate skipped", exc_info=True)


async def rebuild_vault_routers(
    db: AsyncSession,
    *,
    tenant_id: str | None = None,
    redis_client: Redis | None = None,
) -> dict[str, str]:
    del tenant_id
    settings = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
    if settings and not settings.vaultRouterEnabled:
        return {}

    root = Path(get_settings().obsidian_vault_path)
    routers_dir = root / "00-Routers"
    await asyncio.to_thread(routers_dir.mkdir, parents=True, exist_ok=True)

    skills = (
        (
            await db.execute(
                select(JarvisSkill).where(JarvisSkill.isPinnedToDeck.is_(True)).limit(40)
            )
        )
        .scalars()
        .all()
    )

    goals = (
        (await db.execute(select(LifeGoal).where(LifeGoal.status == "active").limit(12)))
        .scalars()
        .all()
    )

    projects = (
        (
            await db.execute(
                select(WorkspaceProject).where(WorkspaceProject.status == "active").limit(12)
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
        path = resolve_safe_vault_path(root, rel)
        _atomic_write(path, body)
        written[rel] = body

    root_lines = [
        "# JARVIS Router Index",
        "",
        "One-hop routing table for JARVIS specialists.",
        "",
        "| Domain | Router |",
        "| --- | --- |",
    ]
    for slug, label in DOMAIN_FILES:
        root_lines.append(f"| {label} | [[00-Routers/{slug}.md]] |")

    root_lines.extend(["", "## Active skills"])
    for sk in skills[:12]:
        root_lines.append(f"- /{sk.slug} → [[90-Skills/{sk.slug}/SKILL.md]]")

    root_md = "\n".join(root_lines)[:3200]
    jarvis_path = resolve_safe_vault_path(root, "JARVIS.md")
    _atomic_write(jarvis_path, root_md + "\n")
    written["JARVIS.md"] = root_md

    try:
        await redis_set_str(redis_client, router_cache_key(), root_md[:4000], ex=ROUTER_CACHE_TTL)
    except Exception:
        logger.debug("router cache set skipped", exc_info=True)

    return written


async def load_router_context(
    db: AsyncSession,
    *,
    tenant_id: str = "default",
    redis_client: Redis | None = None,
) -> str:
    del tenant_id
    cached = await redis_get_str(redis_client, router_cache_key())
    if cached:
        return cached[:3200]
    written = await rebuild_vault_routers(db)
    return (written.get("JARVIS.md") or "")[:3200]
