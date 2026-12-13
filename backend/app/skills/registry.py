"""Vault-backed JarvisSkill registry (90-Skills/**)."""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import get_current_tenant_id, redis_delete
from app.db.models.base import new_id
from app.db.models.skills_artifacts import JarvisSkill
from app.obsidian.vault_service import resolve_tenant_vault_root
from app.skills.path_jail import resolve_jailed_path

logger = logging.getLogger(__name__)

SLUG_RE = re.compile(r"^[a-z0-9-]+$")
SKILLS_PREFIX = "90-Skills"
SKILLS_INDEX_TTL = 300

STARTER_SKILLS: tuple[dict[str, Any], ...] = (
    {
        "slug": "skill-creator",
        "name": "Skill Creator",
        "description": "Convert a workflow into a structured SKILL.md folder.",
        "category": "meta",
        "body": "# Skill Creator\n\nTurn pasted SOPs into `90-Skills/<slug>/SKILL.md` with references.\n",
    },
    {
        "slug": "skill-refactor",
        "name": "Skill Refactor",
        "description": "Split oversized SKILL.md files into reference companions.",
        "category": "meta",
        "body": "# Skill Refactor\n\nAudit SKILL.md files over 1,500 tokens and move tables to references/.\n",
    },
    {
        "slug": "inbox-triage",
        "name": "Inbox Triage",
        "description": "Rank unread Gmail threads needing action (read/draft only).",
        "category": "ops",
        "body": "# Inbox Triage\n\nSummarize top unread threads; never send mail autonomously.\n",
    },
    {
        "slug": "workspace-cleanup",
        "name": "Workspace Cleanup",
        "description": "Report stale sessions, caches, and duplicate embedding clusters.",
        "category": "ops",
        "body": "# Workspace Cleanup\n\nProduce a health report without destructive deletes.\n",
    },
    {
        "slug": "connector-scout",
        "name": "Connector Scout",
        "description": "Find official MCP/CLI/API connectors with a security checklist.",
        "category": "research",
        "body": "# Connector Scout\n\nResearch integration options and output an integration brief.\n",
    },
)


def skills_index_redis_key(tenant_id: str) -> str:
    return f"t:{tenant_id}:jarvis:skills:index:v1"


def parse_skill_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    if not raw.startswith("---"):
        return {}, raw
    parts = raw.split("---", 2)
    if len(parts) < 3:
        return {}, raw
    try:
        meta = yaml.safe_load(parts[1]) or {}
    except yaml.YAMLError:
        meta = {}
    return dict(meta) if isinstance(meta, dict) else {}, parts[2].strip()


def list_reference_files(skill_dir: Path) -> list[dict[str, str]]:
    refs: list[dict[str, str]] = []
    for sub in ("references", "templates"):
        folder = skill_dir / sub
        if not folder.is_dir():
            continue
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                rel = path.relative_to(skill_dir).as_posix()
                refs.append({"path": rel, "kind": sub.rstrip("s"), "description": path.name})
    return refs[:40]


async def invalidate_skills_index(tenant_id: str, *, redis_client: Redis | None = None) -> None:
    try:
        await redis_delete(redis_client, skills_index_redis_key(tenant_id))
    except Exception:
        logger.debug("skills index cache invalidate skipped", exc_info=True)


async def upsert_skill_from_file(
    db: AsyncSession,
    *,
    tenant_id: str,
    vault_rel: str,
    skill_md_text: str,
) -> JarvisSkill | None:
    parts = vault_rel.split("/")
    if len(parts) < 3 or parts[0] != SKILLS_PREFIX:
        return None
    slug = parts[1]
    if not SLUG_RE.match(slug):
        return None

    meta, body = parse_skill_frontmatter(skill_md_text)
    name = str(meta.get("name") or slug.replace("-", " ").title())
    description = str(meta.get("description") or body.split("\n", 1)[0][:500] or name)
    category = str(meta.get("category") or "ops")
    default_model = str(meta.get("default_model") or meta.get("defaultModel") or "auto")
    default_effort = str(meta.get("default_effort") or meta.get("defaultEffort") or "medium")
    output_kind = str(meta.get("output_kind") or meta.get("outputKind") or "markdown")

    skill_dir = resolve_jailed_path(f"{SKILLS_PREFIX}/{slug}", tenant_id=tenant_id)
    refs = list_reference_files(skill_dir)

    stmt = (
        insert(JarvisSkill)
        .values(
            id=new_id(),
            tenantId=tenant_id,
            slug=slug,
            name=name,
            description=description,
            category=category,
            vaultPath=vault_rel
            if vault_rel.endswith("SKILL.md")
            else f"{SKILLS_PREFIX}/{slug}/SKILL.md",
            referenceFilesJson=refs,
            defaultModel=default_model,
            defaultEffort=default_effort,
            outputKind=output_kind,
            isSystemTemplate=bool(meta.get("is_system_template")),
        )
        .on_conflict_do_update(
            index_elements=["tenantId", "slug"],
            set_={
                "name": name,
                "description": description,
                "category": category,
                "vaultPath": f"{SKILLS_PREFIX}/{slug}/SKILL.md",
                "referenceFilesJson": refs,
                "defaultModel": default_model,
                "defaultEffort": default_effort,
                "outputKind": output_kind,
                "updatedAt": datetime.now(UTC),
            },
        )
    )
    await db.execute(stmt)
    await invalidate_skills_index(tenant_id)
    return (
        await db.execute(
            select(JarvisSkill).where(JarvisSkill.tenantId == tenant_id, JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()


async def scan_vault_skills(db: AsyncSession, *, tenant_id: str | None = None) -> int:
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    root = resolve_tenant_vault_root(get_settings().obsidian_vault_path, tid)
    skills_root = root / SKILLS_PREFIX
    count = 0
    if not skills_root.is_dir():
        return 0
    for skill_md in skills_root.glob("*/SKILL.md"):
        rel = skill_md.relative_to(root).as_posix()
        try:
            text = skill_md.read_text(encoding="utf-8")
        except OSError:
            continue
        if await upsert_skill_from_file(db, tenant_id=tid, vault_rel=rel, skill_md_text=text):
            count += 1
    return count


async def seed_starter_skills(db: AsyncSession, *, tenant_id: str) -> None:
    root = resolve_tenant_vault_root(get_settings().obsidian_vault_path, tenant_id)
    for spec in STARTER_SKILLS:
        slug = spec["slug"]
        folder = root / SKILLS_PREFIX / slug
        skill_md = folder / "SKILL.md"
        if skill_md.is_file():
            continue
        folder.mkdir(parents=True, exist_ok=True)
        front = {
            "slug": slug,
            "name": spec["name"],
            "category": spec["category"],
            "default_model": "auto",
            "default_effort": "medium",
            "output_kind": "markdown",
            "is_system_template": True,
        }
        content = "---\n" + yaml.safe_dump(front, sort_keys=False) + "---\n\n" + spec["body"]
        skill_md.write_text(content, encoding="utf-8")
    await scan_vault_skills(db, tenant_id=tenant_id)


async def load_skill_reference(
    db: AsyncSession, slug: str, rel_path: str, *, tenant_id: str
) -> str:
    from app.skills.path_jail import assert_skill_reference

    path = assert_skill_reference(slug, rel_path, tenant_id=tenant_id)
    return path.read_text(encoding="utf-8")
