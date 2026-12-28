"""
File: vault_watcher.py
Description: Real-time watchdog observer + SHA-256 hash-based pgvector indexer over `/vault`.

Responsibilities:
    - Watch `/vault` for Markdown create/modify/delete/move events via `watchdog`.
    - Compare `sha256(file_bytes)` against `ObsidianNoteIndex` so unchanged notes spend 0 tokens.
    - Chunk changed notes (~800 chars, 120 overlap), auto-tag via simple extraction,
      embed via locked `gemini-embedding-2` (768d), and upsert into `KnowledgeEmbedding`.
    - Soft-delete vectors immediately when notes are deleted or renamed.

Dependencies:
    - watchdog
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.obsidian import ObsidianNoteIndex
from app.obsidian.vault_service import chunk_markdown_heading_aware, parse_markdown_note
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)

logger = logging.getLogger(__name__)

IGNORED_PREFIXES: tuple[str, ...] = (
    ".obsidian/",
    ".trash/",
    "99-JARVIS/Dossier/",
)


def should_ignore_vault_path(relative_path: str) -> bool:
    """Return True if path is non-Markdown or inside system-ignored vault folders."""
    norm = relative_path.replace("\\", "/").lstrip("/")
    if not norm.endswith(".md"):
        return True
    return norm.startswith(IGNORED_PREFIXES)


async def delete_note_index(
    db: AsyncSession,
    relative_path: str,
    *,
    tenant_id: str | None = None,
) -> int:
    """Soft-delete old vectors and remove ObsidianNoteIndex row for deleted/moved notes."""
    from app.core.utils import AccountScope, owned, resolve_account_scope

    current = resolve_account_scope()
    scope = AccountScope(tenant_id=tenant_id or current.tenant_id, owner_id=current.owner_id)
    norm_rel = relative_path.replace("\\", "/").lstrip("/")
    res = await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == scope.tenant_id,
            KnowledgeEmbedding.ownerId == scope.owner_id,
            KnowledgeEmbedding.sourceType.in_(("obsidian", "obsidian_note")),
            KnowledgeEmbedding.sourceRef == norm_rel,
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False)
    )
    await db.execute(
        delete(ObsidianNoteIndex).where(
            *owned(ObsidianNoteIndex, scope),
            ObsidianNoteIndex.relativePath == norm_rel,
        )
    )
    await db.commit()
    return res.rowcount or 0


def extract_simple_tags(title: str, body: str) -> list[str]:
    """Extract simple tags from title and body using regex."""
    # Extract #tags from body
    tag_pattern = r"#([a-zA-Z0-9_-]+)"
    tags = set(re.findall(tag_pattern, body))
    # Add words from title as potential tags
    title_words = re.findall(r"[a-zA-Z]{3,}", title.lower())
    tags.update(title_words[:5])
    return list(tags)[:10]


class VaultEventHandler(FileSystemEventHandler):
    """Handle file system events for Obsidian vault."""

    def __init__(
        self,
        vault_path: Path,
        session_maker: async_sessionmaker[AsyncSession],
        redis_client: Redis,
    ) -> None:
        self.vault_path = vault_path
        self.session_maker = session_maker
        self.redis_client = redis_client
        self._pending: asyncio.Queue[tuple[str, str]] = asyncio.Queue()

    def on_modified(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._pending.put_nowait(("modified", event.src_path))

    def on_created(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._pending.put_nowait(("created", event.src_path))

    def on_deleted(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._pending.put_nowait(("deleted", event.src_path))

    def on_moved(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._pending.put_nowait(("moved", event.src_path))

    async def process_events(self) -> None:
        """Process pending file system events."""
        while not self._pending.empty():
            event_type, src_path = await self._pending.get()
            try:
                await self._handle_event(event_type, Path(src_path))
            except Exception as exc:
                logger.error("Failed to handle %s event for %s: %s", event_type, src_path, exc)

    async def _handle_event(self, event_type: str, full_path: Path) -> None:
        try:
            relative_path = full_path.relative_to(self.vault_path)
        except ValueError:
            return

        if should_ignore_vault_path(str(relative_path)):
            return

        from app.services.telemetry_bus import start_run

        async with self.session_maker() as db:
            handle = await start_run(
                db,
                self.redis_client,
                trigger_type="vault",
                title=f"Vault · {event_type} {relative_path.name}",
                active_region="rag",
            )
            if event_type in ("created", "modified"):
                res = await index_single_note(db, relative_path, full_path)
                await handle.emit(
                    "vault_sync",
                    "rag",
                    f"Note {res['status']}: {relative_path.as_posix()} ({res.get('chunks', 0)} chunks)",
                    tool_id="obsidian",
                    tool_name="vault_watcher",
                    orbit_id="vault",
                    status="ok",
                    payload=res,
                )
                await handle.finish("completed", f"Indexed {relative_path.as_posix()}")
            elif event_type in ("deleted", "moved"):
                removed_chunks = await delete_note_index(db, str(relative_path))
                await handle.emit(
                    "vault_sync",
                    "rag",
                    f"Removed note index: {relative_path.as_posix()} ({removed_chunks} chunks)",
                    tool_id="obsidian",
                    tool_name="vault_watcher",
                    orbit_id="vault",
                    status="ok",
                )
                await handle.finish("completed", f"Removed {relative_path.as_posix()}")


async def index_single_note(
    db: AsyncSession,
    relative_path: Path,
    full_path: Path,
    *,
    tenant_id: str | None = None,
    owner_id: str | None = None,
    commit: bool = True,
) -> dict[str, Any]:
    """Index or update a single Obsidian Markdown note into ObsidianNoteIndex & KnowledgeEmbedding."""
    raw_bytes = full_path.read_bytes()  # noqa: ASYNC240
    content_hash = hashlib.sha256(raw_bytes).hexdigest()
    from app.core.utils import AccountScope, owned, resolve_account_scope

    scope = AccountScope(
        tenant_id=(tenant_id or resolve_account_scope().tenant_id),
        owner_id=(owner_id or resolve_account_scope().owner_id),
    )
    norm_rel = str(relative_path).replace("\\", "/").lstrip("/")
    folder_str = relative_path.parent.as_posix()
    if folder_str in (".", ""):
        folder_str = "/"

    existing_idx = (
        await db.execute(
            select(ObsidianNoteIndex).where(
                ObsidianNoteIndex.relativePath == norm_rel,
                *owned(ObsidianNoteIndex, scope),
            )
        )
    ).scalar_one_or_none()

    if existing_idx is not None and existing_idx.contentHash == content_hash:
        return {"status": "unchanged", "relative_path": norm_rel, "chunks": existing_idx.chunkCount}

    raw_text = raw_bytes.decode("utf-8", errors="replace")
    parsed = parse_markdown_note(raw_text, fallback_title=full_path.stem)
    safe_frontmatter = (
        json.loads(json.dumps(parsed.frontmatter, default=str)) if parsed.frontmatter else {}
    )
    tags = sorted(set(parsed.tags) | set(extract_simple_tags(parsed.title, parsed.body)))[:12]
    chunks = chunk_markdown_heading_aware(parsed.body, max_chars=800, overlap=120) or [parsed.title]

    # Soft-delete prior active chunks for this note path
    await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == scope.tenant_id,
            KnowledgeEmbedding.ownerId == scope.owner_id,
            KnowledgeEmbedding.sourceType == "obsidian",
            KnowledgeEmbedding.sourceRef == norm_rel,
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False)
    )

    for chunk in chunks:
        embedding = await generate_gemini_embedding(db, chunk)
        kb = KnowledgeEmbedding(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            title=parsed.title,
            autoTitle=parsed.title,
            content=chunk,
            category=parsed.category or "obsidian",
            kind="fact",
            entityKey=norm_rel,
            sourceType="obsidian",
            sourceRef=norm_rel,
            b2ObjectKey=None,
            ingestStatus="ready" if embedding is not None else "embedding_failed",
            isPublic=parsed.is_public,
            embeddingModel=LOCKED_EMBEDDING_MODEL,
            dimensions=LOCKED_EMBEDDING_DIMS,
            isActive=True,
            embedding=embedding,
        )
        db.add(kb)

    if existing_idx:
        existing_idx.contentHash = content_hash
        existing_idx.folder = folder_str
        existing_idx.title = parsed.title
        existing_idx.frontmatterJson = safe_frontmatter
        existing_idx.tags = tags
        existing_idx.wikilinks = parsed.wikilinks
        existing_idx.isPublic = parsed.is_public
        existing_idx.chunkCount = len(chunks)
        existing_idx.lastIndexedAt = datetime.now(UTC)
        status = "updated"
    else:
        db.add(
            ObsidianNoteIndex(
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                relativePath=norm_rel,
                folder=folder_str,
                title=parsed.title,
                contentHash=content_hash,
                frontmatterJson=safe_frontmatter,
                tags=tags,
                wikilinks=parsed.wikilinks,
                isPublic=parsed.is_public,
                chunkCount=len(chunks),
                lastIndexedAt=datetime.now(UTC),
            )
        )
        status = "synced"

    if commit:
        await db.commit()
    else:
        await db.flush()
    return {"status": status, "relative_path": norm_rel, "chunks": len(chunks)}


async def sync_full_vault(db: AsyncSession, vault_path: str | Path) -> dict[str, Any]:
    """Scan all Markdown files under `vault_path` and sync ObsidianNoteIndex + embeddings."""
    root = await asyncio.to_thread(Path(vault_path).resolve)
    if not await asyncio.to_thread(root.is_dir):
        return {
            "synced": 0,
            "updated": 0,
            "removed": 0,
            "unchanged": 0,
            "errors": ["Vault path missing"],
        }

    synced = 0
    updated = 0
    unchanged = 0
    removed = 0
    errors: list[str] = []
    seen_paths: set[str] = set()

    md_files = await asyncio.to_thread(lambda: sorted(root.rglob("*.md")))
    for md_file in md_files:
        try:
            rel = md_file.relative_to(root)
        except ValueError:
            continue
        norm_rel = str(rel).replace("\\", "/").lstrip("/")
        if should_ignore_vault_path(norm_rel):
            continue
        seen_paths.add(norm_rel)
        try:
            res = await index_single_note(db, rel, md_file)
            st = res.get("status")
            if st == "synced":
                synced += 1
            elif st == "updated":
                updated += 1
            else:
                unchanged += 1
        except Exception as exc:
            errors.append(f"{norm_rel}: {exc}")

    # Remove stale DB records within the active account scope whose files no longer exist
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope()
    existing_rows = (
        (
            await db.execute(
                select(ObsidianNoteIndex.relativePath).where(*owned(ObsidianNoteIndex, scope))
            )
        )
        .scalars()
        .all()
    )
    for rel_path in existing_rows:
        if rel_path not in seen_paths:
            await delete_note_index(db, rel_path, tenant_id=scope.tenant_id)
            removed += 1

    return {
        "synced": synced,
        "updated": updated,
        "removed": removed,
        "unchanged": unchanged,
        "errors": errors,
    }


class ObsidianVaultWatcher:
    """Watch Obsidian vault and index notes in real-time."""

    def __init__(
        self,
        vault_path: str,
        session_maker: async_sessionmaker[AsyncSession],
        redis_client: Redis,
    ) -> None:
        self.vault_path = Path(vault_path).resolve()
        self.session_maker = session_maker
        self.redis_client = redis_client
        self.observer: Observer | None = None
        self.handler: VaultEventHandler | None = None
        self._processing_task: asyncio.Task | None = None

    def start(self, loop: asyncio.AbstractEventLoop) -> None:
        """Start the watchdog observer and event processing loop."""
        if self.observer is not None:
            return
        if not self.vault_path.is_dir():
            logger.warning(
                "Obsidian vault path %s does not exist; watcher not started.",
                self.vault_path,
            )
            return

        self.handler = VaultEventHandler(self.vault_path, self.session_maker, self.redis_client)
        self.observer = Observer()
        self.observer.schedule(self.handler, str(self.vault_path), recursive=True)
        self.observer.start()

        self._processing_task = loop.create_task(self._process_loop())

    async def _process_loop(self) -> None:
        while True:
            try:
                await self.handler.process_events()
            except Exception as exc:
                logger.error("Vault watcher event loop error: %s", exc)
            await asyncio.sleep(1)

    def stop(self) -> None:
        """Stop the watchdog observer and processing loop."""
        if self._processing_task is not None:
            self._processing_task.cancel()
            self._processing_task = None
        if self.observer is not None:
            self.observer.stop()
            self.observer.join(timeout=5)
            self.observer = None
