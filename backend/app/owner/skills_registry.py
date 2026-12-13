"""Owner HQ vault-backed ops skills (/vault/owner-hq/90-Skills)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.base import new_id
from app.db.models.owner_ops import OwnerOpsSkill

OWNER_SKILLS: tuple[dict[str, Any], ...] = (
    {
        "slug": "fleet-audit",
        "name": "Fleet Audit",
        "description": "Audit active Playwright sessions and stale containers.",
        "body": "# Fleet Audit\n\nSummarize browser fleet RAM and elapsed minutes.\n",
    },
    {
        "slug": "pg17-storage-report",
        "name": "PG17 Storage Report",
        "description": "Table breakdown against the 1 GB PG17 guard.",
        "body": "# PG17 Storage\n\nReport storage guard evaluation and top tables.\n",
    },
    {
        "slug": "waitlist-digest",
        "name": "Waitlist Digest",
        "description": "Pending invites and onboarding funnel metrics.",
        "body": "# Waitlist Digest\n\nSummarize signups and onboarding stages.\n",
    },
    {
        "slug": "tenant-error-triage",
        "name": "Tenant Error Triage",
        "description": "Aggregate sanitized error clusters across tenants.",
        "body": "# Tenant Error Triage\n\nAnonymized TurnFailure clusters only.\n",
    },
    {
        "slug": "platform-cleanup",
        "name": "Platform Cleanup",
        "description": "Reap orphaned browser contexts and stale Redis keys.",
        "body": "# Platform Cleanup\n\nNon-destructive cleanup recommendations.\n",
    },
)


def resolve_owner_vault_root() -> Path:
    settings = get_settings()
    return Path(settings.obsidian_vault_path) / "owner-hq"


async def seed_owner_ops_skills(db: AsyncSession) -> None:
    root = resolve_owner_vault_root()
    for spec in OWNER_SKILLS:
        slug = spec["slug"]
        folder = root / "90-Skills" / slug
        skill_md = folder / "SKILL.md"
        if not skill_md.is_file():
            folder.mkdir(parents=True, exist_ok=True)
            front = {
                "slug": slug,
                "name": spec["name"],
                "default_model": "auto",
                "default_effort": "medium",
                "output_kind": "markdown",
            }
            text = "---\n" + yaml.safe_dump(front, sort_keys=False) + "---\n\n" + spec["body"]
            skill_md.write_text(text, encoding="utf-8")

        existing = (
            await db.execute(select(OwnerOpsSkill).where(OwnerOpsSkill.slug == slug))
        ).scalar_one_or_none()
        if existing:
            continue
        db.add(
            OwnerOpsSkill(
                id=new_id(),
                slug=slug,
                name=spec["name"],
                description=spec["description"],
                vaultPath=f"90-Skills/{slug}/SKILL.md",
            )
        )
    await db.flush()
