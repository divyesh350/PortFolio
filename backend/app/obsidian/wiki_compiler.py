"""Incremental 10-Raw/ → 20-Wiki/ living wiki compiler (non-destructive)."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.obsidian.vault_watcher import index_single_note


def _vault_root() -> Path:
    return Path(get_settings().obsidian_vault_path).resolve()


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


async def compile_wiki_incremental(
    db: AsyncSession,
    *,
    tenant_id: str | None = None,
    max_files: int = 15,
) -> dict[str, Any]:
    """Compile raw notes in `10-Raw/` into living wiki pages in `20-Wiki/`."""
    del tenant_id  # Single-user platform
    root = _vault_root()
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

        topic = re.sub(r"\.md$", "", path.name)
        topic_slug = re.sub(r"[^a-z0-9-]+", "-", topic.lower()).strip("-") or "topic"
        target_rel = Path(f"20-Wiki/{topic_slug}.md")
        target = wiki_dir / f"{topic_slug}.md"
        if target.is_file():
            head = target.read_text(encoding="utf-8", errors="ignore")[:240]
            if f'source_sha256: "{digest}"' in head or "---\nupdated_at:" not in head:
                skipped += 1
                continue
        body = (
            f"---\nupdated_at: {datetime.now(UTC).isoformat()}\n"
            f'source_sha256: "{digest}"\n'
            f'sources: ["[[{rel}]]"]\nconfidence: 0.72\n---\n\n'
            f"# {topic.replace('-', ' ').title()}\n\n"
            f"Compiled from [[{rel}]].\n\n{text[:4000]}\n"
        )
        target.write_text(body, encoding="utf-8")
        await index_single_note(db, target_rel, target)
        compiled += 1

    index_path = wiki_dir / "index.md"
    topics = sorted(p.name for p in wiki_dir.glob("*.md") if p.name != "index.md")
    index_path.write_text(
        "# Wiki index\n\n" + "\n".join(f"- [[{t}]]" for t in topics) + "\n",
        encoding="utf-8",
    )
    return {"compiled": compiled, "skipped": skipped}
