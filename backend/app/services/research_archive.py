"""Project durable research artifacts into Obsidian independently of delivery."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import account_context
from app.db.models.skills_artifacts import JarvisArtifact
from app.obsidian.vault_service import (
    render_markdown_note,
    resolve_safe_vault_path,
    write_note_atomic,
)
from app.obsidian.vault_watcher import index_single_note


def _materialize_note(root: Path, artifact: JarvisArtifact) -> tuple[Path, Path]:
    timestamp = artifact.createdAt.strftime("%Y-%m-%dT%H%M%SZ")
    relative = Path("02-Research") / f"{timestamp}-{artifact.id}.md"
    path = resolve_safe_vault_path(root, str(relative))
    # A note can already exist after a crash between the file and database writes.
    # Its current text may contain edits from Obsidian, so index it as-is.
    if not path.exists():
        body = artifact.contentText or ""
        if artifact.kind == "json":
            fence = "`" * max(3, 1 + max(map(len, re.findall(r"`+", body)), default=0))
            body = f"{fence}json\n{body}\n{fence}"
        note = render_markdown_note(
            {"title": artifact.title, "artifact_id": artifact.id, "is_public": False},
            f"# {artifact.title}\n\n{body}",
        )
        write_note_atomic(path, note)
    return relative, path


async def sync_next_research_note(db: AsyncSession, vault_root: str | Path) -> bool:
    """Retry one unpublished note using its existing artifact as the durable source."""
    root = Path(vault_root)
    if not await asyncio.to_thread(root.is_dir):
        return False
    artifact = (
        await db.scalars(
            select(JarvisArtifact)
            .where(
                JarvisArtifact.sourceType == "chat_research",
                JarvisArtifact.obsidianPath.is_(None),
                JarvisArtifact.isArchived.is_(False),
            )
            .order_by(JarvisArtifact.createdAt, JarvisArtifact.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
    ).first()
    if artifact is None:
        return False
    relative, path = await asyncio.to_thread(_materialize_note, root, artifact)
    artifact.obsidianPath = relative.as_posix()
    with account_context(artifact.tenantId, artifact.ownerId):
        try:
            await index_single_note(
                db,
                relative,
                path,
                tenant_id=artifact.tenantId,
                owner_id=artifact.ownerId,
                commit=False,
            )
            await db.commit()
        except IntegrityError:
            await db.rollback()
            raise
    return True


def classify_archive_error(exc: BaseException) -> str:
    """Safe scheduler diagnostic without leaking SQL or secrets."""
    if isinstance(exc, IntegrityError):
        return "integrity"
    return exc.__class__.__name__
