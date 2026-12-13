"""
File: vault_watcher.py
Description: Real-time watchdog observer + SHA-256 hash-based pgvector indexer over `/vault`.

Responsibilities:
    - Watch `/vault` for Markdown create/modify/delete/move events via `watchdog`.
    - Compare `sha256(file_bytes)` against `ObsidianNoteIndex` so unchanged notes spend 0 tokens.
    - Chunk changed notes (~800 chars, 120 overlap), auto-tag via background LLM when empty,
      embed via locked `gemini-embedding-2` (768d), and upsert into `KnowledgeEmbedding`.
    - Soft-delete vectors immediately when notes are deleted or renamed.

Dependencies:
    - watchdog
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import delete, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.v11 import ObsidianNoteIndex
from app.obsidian.vault_service import chunk_markdown_heading_aware, parse_markdown_note
from app.services.background_llm import generate_background_tags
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
            ObsidianNoteIndex.tenantId == tid,
            ObsidianNoteIndex.relativePath == relative_path,
        )
    )
    await db.commit()
    return int(res.rowcount or 0)


async def sync_note_file(
    db: AsyncSession,
    redis_client: Redis | None,
    vault_root: str | Path,
    relative_path: str,
    *,
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Index a single `.md` file into ObsidianNoteIndex + KnowledgeEmbedding if hash changed."""
    from app.core.utils import get_current_tenant_id

    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    norm_rel = relative_path.replace("\\", "/").lstrip("/")
    if should_ignore_vault_path(norm_rel):
        return {"status": "ignored", "relative_path": norm_rel}

    full_path = Path(vault_root) / norm_rel
    if not full_path.exists():
        removed = await delete_note_index(db, norm_rel, tenant_id=tid)
        return {"status": "deleted", "relative_path": norm_rel, "deactivated_chunks": removed}

    raw_bytes = full_path.read_bytes()
    content_hash = hashlib.sha256(raw_bytes).hexdigest()

    existing_idx = (
        await db.execute(
            select(ObsidianNoteIndex).where(
                ObsidianNoteIndex.tenantId == tid,
                ObsidianNoteIndex.relativePath == norm_rel,
            )
        )
    ).scalar_one_or_none()

    if existing_idx is not None and existing_idx.contentHash == content_hash:
        return {"status": "unchanged", "relative_path": norm_rel, "tokens_used": 0}

    raw_text = raw_bytes.decode("utf-8", errors="replace")
    parsed = parse_markdown_note(raw_text, fallback_title=full_path.stem)
    tags = list(parsed.tags)
    if not tags and parsed.body:
        tags = await generate_background_tags(
            db,
            redis_client,
            parsed.title,
            parsed.body,
            privacy_sensitive=not parsed.is_public,
        )

    chunks = chunk_markdown_heading_aware(parsed.body, max_chars=800, overlap=120)

    # Soft-delete prior active chunks for this note path
    await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == tid,
            KnowledgeEmbedding.sourceType == "obsidian",
            KnowledgeEmbedding.sourceRef == norm_rel,
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False)
    )

    from app.db.models.platform import TenantHealth
    from app.services.abuse_rules import check_embedding_ingest_allowed
    from app.services.plans_ledger import get_entitlements

    health = (
        await db.execute(select(TenantHealth).where(TenantHealth.tenantId == tid))
    ).scalar_one_or_none()
    entitlements = await get_entitlements(db, redis_client, tid)
    embed_gate = await check_embedding_ingest_allowed(
        redis_client,
        tenant_id=tid,
        vector_chunks=int(health.vectorChunks if health else 0),
        entitlements=entitlements,
    )
    if not embed_gate.allowed:
        return {
            "status": "blocked",
            "relative_path": norm_rel,
            "reason": embed_gate.code,
        }

    inserted = 0
    for idx, chunk_text in enumerate(chunks):
        vec = await generate_gemini_embedding(db, f"{parsed.title}\n{chunk_text}")
        db.add(
            KnowledgeEmbedding(
                tenantId=tid,
                title=parsed.title if len(chunks) == 1 else f"{parsed.title} ({idx + 1})",
                content=chunk_text,
                category=parsed.category,
                kind="fact",
                sourceType="obsidian",
                sourceRef=norm_rel,
                isPublic=parsed.is_public,
                embeddingModel=LOCKED_EMBEDDING_MODEL,
                dimensions=LOCKED_EMBEDDING_DIMS,
                isActive=True,
                embedding=vec,
            )
        )
        inserted += 1

    folder = norm_rel.split("/")[0] if "/" in norm_rel else "root"
    now = datetime.now(UTC)
    if existing_idx is None:
        db.add(
            ObsidianNoteIndex(
                tenantId=tid,
                relativePath=norm_rel,
                folder=folder,
                title=parsed.title,
                contentHash=content_hash,
                frontmatterJson=parsed.frontmatter,
                tags=tags,
                wikilinks=parsed.wikilinks,
                isPublic=parsed.is_public,
                chunkCount=inserted,
                lastIndexedAt=now,
            )
        )
    else:
        existing_idx.folder = folder
        existing_idx.title = parsed.title
        existing_idx.contentHash = content_hash
        existing_idx.frontmatterJson = parsed.frontmatter
        existing_idx.tags = tags
        existing_idx.wikilinks = parsed.wikilinks
        existing_idx.isPublic = parsed.is_public
        existing_idx.chunkCount = inserted
        existing_idx.lastIndexedAt = now

    if norm_rel.startswith("90-Skills/") and norm_rel.endswith("/SKILL.md"):
        try:
            from app.skills.registry import upsert_skill_from_file

            await upsert_skill_from_file(
                db,
                tenant_id=tid,
                vault_rel=norm_rel,
                skill_md_text=raw_text,
            )
        except (ValueError, OSError) as exc:
            logger.debug("Skill registry upsert skipped for %s: %s", norm_rel, exc)

    if norm_rel == "JARVIS.md" or norm_rel.startswith("00-Routers/"):
        try:
            from app.obsidian.router_index import invalidate_router_cache

            await invalidate_router_cache(tid)
        except (RedisError, OSError):
            logger.debug("Router cache invalidate skipped", exc_info=True)

    await db.commit()
    return {
        "status": "indexed",
        "relative_path": norm_rel,
        "chunks": inserted,
        "is_public": parsed.is_public,
    }


def _list_vault_markdown_relpaths(root: Path) -> list[str] | None:
    if not root.exists():
        return None
    relpaths: list[str] = []
    for md_path in sorted(root.rglob("*.md")):
        rel = md_path.relative_to(root).as_posix()
        if not should_ignore_vault_path(rel):
            relpaths.append(rel)
    return relpaths


async def scan_and_sync_vault(
    db: AsyncSession,
    redis_client: Redis | None,
    vault_root: str | Path,
    *,
    tenant_id: str | None = None,
) -> dict[str, int]:
    """Reconcile all `.md` files under `/vault` against `ObsidianNoteIndex`."""
    from app.core.utils import get_current_tenant_id

    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    root = Path(vault_root)
    counts = {"indexed": 0, "unchanged": 0, "deleted": 0}
    relpaths = await asyncio.to_thread(_list_vault_markdown_relpaths, root)
    if relpaths is None:
        return counts

    on_disk: set[str] = set()
    for rel in relpaths:
        on_disk.add(rel)
        res = await sync_note_file(db, redis_client, root, rel, tenant_id=tid)
        status = res.get("status")
        if status in counts:
            counts[str(status)] += 1

    indexed_rows = (
        (
            await db.execute(
                select(ObsidianNoteIndex.relativePath).where(ObsidianNoteIndex.tenantId == tid)
            )
        )
        .scalars()
        .all()
    )
    for rel in indexed_rows:
        if rel not in on_disk:
            await delete_note_index(db, rel, tenant_id=tid)
            counts["deleted"] += 1

    return counts


class _DebouncedVaultHandler(FileSystemEventHandler):
    """Bridges watchdog filesystem thread events onto the FastAPI asyncio event loop."""

    def __init__(
        self,
        vault_root: Path,
        loop: asyncio.AbstractEventLoop,
        session_maker: async_sessionmaker[AsyncSession],
        redis_client: Redis | None,
    ) -> None:
        self._root = vault_root
        self._loop = loop
        self._session_maker = session_maker
        self._redis = redis_client

    def _dispatch(self, path_str: str) -> None:
        try:
            rel = Path(path_str).resolve().relative_to(self._root.resolve()).as_posix()
        except ValueError:
            return
        if should_ignore_vault_path(rel):
            return

        async def _run() -> None:
            try:
                async with self._session_maker() as session:
                    await sync_note_file(session, self._redis, self._root, rel)
            except (SQLAlchemyError, RedisError, OSError, ValueError, RuntimeError) as exc:
                logger.warning("Vault watcher sync failed for %s: %s", rel, exc)

        asyncio.run_coroutine_threadsafe(_run(), self._loop)

    def on_created(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._dispatch(str(event.src_path))

    def on_modified(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._dispatch(str(event.src_path))

    def on_deleted(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._dispatch(str(event.src_path))

    def on_moved(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._dispatch(str(event.src_path))
            dest = getattr(event, "dest_path", None)
            if dest:
                self._dispatch(str(dest))


class ObsidianVaultWatcher:
    """Lifecycle wrapper around watchdog Observer watching `/vault`."""

    def __init__(
        self,
        vault_root: str | Path,
        session_maker: async_sessionmaker[AsyncSession],
        redis_client: Redis | None = None,
    ) -> None:
        self._root = Path(vault_root)
        self._session_maker = session_maker
        self._redis = redis_client
        self._observer: Any = None

    def start(self, loop: asyncio.AbstractEventLoop) -> bool:
        """Start recursive file observer if vault directory exists."""
        if not self._root.exists():
            logger.info("Obsidian vault directory %s does not exist yet; watcher idle.", self._root)
            return False
        handler = _DebouncedVaultHandler(self._root, loop, self._session_maker, self._redis)
        observer = Observer()
        observer.schedule(handler, str(self._root), recursive=True)
        observer.start()
        self._observer = observer
        return True

    def stop(self) -> None:
        """Stop watchdog observer cleanly on shutdown."""
        if self._observer is not None:
            self._observer.stop()
            self._observer.join(timeout=3)
            self._observer = None
