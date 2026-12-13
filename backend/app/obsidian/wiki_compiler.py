"""Incremental 10-Raw/ → 20-Wiki/ living wiki compiler (non-destructive)."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.base import new_id
from app.db.models.v15_flagship import WikiSourceSync


def _tenant_vault_root(tenant_id: str) -> Path:
    base = Path(get_settings().obsidian_vault_path)
    return base / "tenants" / tenant_id


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


async def compile_wiki_incremental(
    db: AsyncSession,
    *,
    tenant_id: str,
    max_files: int = 15,
) -> dict[str, Any]:
    root = _tenant_vault_root(tenant_id)
    raw_dir = root / "10-Raw"
    wiki_dir = root / "20-Wiki"
    wiki_dir.mkdir(parents=True, exist_ok=True)
    (root / "AGENTS.md").touch(exist_ok=True)

    compiled = 0
    skipped = 0
    if not raw_dir.is_dir():
        return {"compiled": 0, "skipped": 0, "reason": "no_raw_dir"}

    raw_files = sorted(raw_dir.glob("*.md"))[:max_files]
    for path in raw_files:
        rel = f"10-Raw/{path.name}"
        text = path.read_text(encoding="utf-8", errors="ignore")
        digest = _sha256_text(text)
        existing = (
            await db.execute(
                select(WikiSourceSync).where(
                    WikiSourceSync.tenantId == tenant_id,
                    WikiSourceSync.rawVaultPath == rel,
                )
            )
        ).scalar_one_or_none()
        if existing and existing.contentSha256 == digest and existing.status == "compiled":
            skipped += 1
            continue

        topic = re.sub(r"\.md$", "", path.name)
        topic_slug = re.sub(r"[^a-z0-9-]+", "-", topic.lower()).strip("-") or "topic"
        target_rel = f"20-Wiki/{topic_slug}.md"
        target = wiki_dir / f"{topic_slug}.md"
        body = (
            f"---\nupdated_at: {datetime.now(UTC).isoformat()}\n"
            f'sources: ["[[{rel}]]"]\nconfidence: 0.72\n---\n\n'
            f"# {topic.replace('-', ' ').title()}\n\n"
            f"Compiled from [[{rel}]].\n\n{text[:4000]}\n"
        )
        if target.is_file() and "---\nupdated_at:" not in target.read_text(encoding="utf-8")[:80]:
            skipped += 1
            continue
        target.write_text(body, encoding="utf-8")

        if existing:
            existing.contentSha256 = digest
            existing.targetWikiPath = target_rel
            existing.status = "compiled"
            existing.compiledAt = datetime.now(UTC)
        else:
            db.add(
                WikiSourceSync(
                    id=new_id(),
                    tenantId=tenant_id,
                    rawVaultPath=rel,
                    contentSha256=digest,
                    targetWikiPath=target_rel,
                    status="compiled",
                    compiledAt=datetime.now(UTC),
                )
            )
        compiled += 1

    index_path = wiki_dir / "index.md"
    topics = sorted(p.name for p in wiki_dir.glob("*.md") if p.name != "index.md")
    index_path.write_text(
        "# Wiki index\n\n" + "\n".join(f"- [[{t}]]" for t in topics) + "\n",
        encoding="utf-8",
    )
    await db.commit()
    return {"compiled": compiled, "skipped": skipped}
