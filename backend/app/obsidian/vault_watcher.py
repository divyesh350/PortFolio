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
    from app.core.utils import get_current_tenant_id

    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    res = await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == tid,
            KnowledgeEmbedding.sourceType == "obsidian",
            KnowledgeEmbedding.sourceRef == relative_path,
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False)
    )
    await db.execute(
        delete(ObsidianNoteIndex).where(
            ObsidianNoteIndex.relativePath == relative_path,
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

        async with self.session_maker() as db:
            if event_type in ("created", "modified"):
                await self._index_note(db, relative_path, full_path)
            elif event_type == "deleted":
                await delete_note_index(db, str(relative_path))
            elif event_type == "moved":
                # For moved, we'd need dest_path - simplified for now
                await delete_note_index(db, str(relative_path))

    async def _index_note(
        self,
        db: AsyncSession,
        relative_path: Path,
        full_path: Path,
    ) -> dict[str, Any]:
        """Index a single note into KnowledgeEmbedding."""
        raw_bytes = full_path.read_bytes()  # noqa: ASYNC240
        content_hash = hashlib.sha256(raw_bytes).hexdigest()
        norm_rel = str(relative_path).replace("\\", "/")

        existing_idx = (
            await db.execute(
                select(ObsidianNoteIndex).where(
                    ObsidianNoteIndex.relativePath == norm_rel,
                )
            )
        ).scalar_one_or_none()

        if existing_idx is not None and existing_idx.contentHash == content_hash:
            return {"status": "unchanged", "relative_path": norm_rel, "tokens_used": 0}

        raw_text = raw_bytes.decode("utf-8", errors="replace")
        parsed = parse_markdown_note(raw_text, fallback_title=full_path.stem)

        # Simple tag extraction instead of background LLM
        tags = extract_simple_tags(parsed.title, parsed.body)

        chunks = chunk_markdown_heading_aware(parsed.body, max_chars=800, overlap=120)

        # Soft-delete prior active chunks for this note path
        await db.execute(
            update(KnowledgeEmbedding)
            .where(
                KnowledgeEmbedding.sourceType == "obsidian",
                KnowledgeEmbedding.sourceRef == norm_rel,
                KnowledgeEmbedding.isActive.is_(True),
            )
            .values(isActive=False)
        )

        # Check vector budget (simplified)
        total_chunks = (
            (
                await db.execute(
                    select(KnowledgeEmbedding).where(
                        KnowledgeEmbedding.sourceType == "obsidian",
                        KnowledgeEmbedding.isActive.is_(True),
                    )
                )
            )
            .scalars()
            .all()
        )

        max_chunks = 50000  # Simplified cap
        if len(total_chunks) + len(chunks) > max_chunks:
            logger.warning("Vector budget exceeded, skipping note: %s", norm_rel)
            return {"status": "budget_exceeded", "relative_path": norm_rel}

        # Generate embeddings for chunks
        for _i, chunk in enumerate(chunks):
            embedding = await generate_gemini_embedding(chunk)
            kb = KnowledgeEmbedding(
                title=parsed.title,
                autoTitle=parsed.title,
                content=chunk,
                category="obsidian",
                kind="fact",
                entityKey=norm_rel,
                sourceType="obsidian",
                sourceRef=norm_rel,
                b2ObjectKey=None,
                ingestStatus="ready",
                isPublic=False,
                embeddingModel=LOCKED_EMBEDDING_MODEL,
                dimensions=LOCKED_EMBEDDING_DIMS,
                isActive=True,
                embedding=embedding,
            )
            db.add(kb)

        # Upsert ObsidianNoteIndex
        if existing_idx:
            existing_idx.contentHash = content_hash
            existing_idx.folder = str(relative_path.parent)
            existing_idx.title = parsed.title
            existing_idx.frontmatterJson = parsed.frontmatter
            existing_idx.tags = tags
            existing_idx.wikilinks = parsed.wikilinks
            existing_idx.isPublic = parsed.is_public
            existing_idx.chunkCount = len(chunks)
            existing_idx.lastIndexedAt = datetime.now(UTC)
        else:
            db.add(
                ObsidianNoteIndex(
                    relativePath=norm_rel,
                    folder=str(relative_path.parent),
                    title=parsed.title,
                    contentHash=content_hash,
                    frontmatterJson=parsed.frontmatter,
                    tags=tags,
                    wikilinks=parsed.wikilinks,
                    isPublic=parsed.is_public,
                    chunkCount=len(chunks),
                    lastIndexedAt=datetime.now(UTC),
                )
            )

        await db.commit()
        return {"status": "indexed", "relative_path": norm_rel, "chunks": len(chunks)}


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
