"""
File: obsidian.py
Description: Obsidian Vault endpoints (single-user).

Routes:
    - GET  /api/obsidian/notes                - List indexed notes
    - GET  /api/obsidian/notes/{path}         - Get note content
    - POST /api/obsidian/sync                 - Trigger vault sync
    - GET  /api/obsidian/search               - Search notes

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.session import get_db_session
from app.obsidian.vault_service import resolve_safe_vault_path
from app.obsidian.vault_watcher import sync_full_vault
from app.services.telemetry_bus import start_run

router = APIRouter(prefix="/api/obsidian", tags=["obsidian"])


class SyncResponse(BaseModel):
    synced: int
    updated: int
    removed: int
    unchanged: int = 0
    errors: list[str] = []


@router.get("/notes")
async def list_notes(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    folder: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, Any]]:
    query = select(ObsidianNoteIndex).order_by(
        ObsidianNoteIndex.folder.asc(), ObsidianNoteIndex.title.asc()
    )
    if folder:
        query = query.where(ObsidianNoteIndex.folder == folder)
    query = query.limit(limit)
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": n.id,
            "relativePath": n.relativePath,
            "folder": n.folder,
            "title": n.title,
            "contentHash": n.contentHash,
            "frontmatterJson": n.frontmatterJson,
            "tags": n.tags,
            "wikilinks": n.wikilinks,
            "isPublic": n.isPublic,
            "chunkCount": n.chunkCount,
            "lastIndexedAt": n.lastIndexedAt.isoformat(),
        }
        for n in rows
    ]


@router.get("/notes/{path:path}")
async def get_note(
    path: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    note = (
        await db.execute(select(ObsidianNoteIndex).where(ObsidianNoteIndex.relativePath == path))
    ).scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    content: str | None = None
    try:
        vault_path = resolve_safe_vault_path(get_settings().obsidian_vault_path, note.relativePath)
        if vault_path.is_file():
            content = vault_path.read_text(encoding="utf-8", errors="replace")
    except (OSError, ValueError):
        content = None
    return {
        "id": note.id,
        "relativePath": note.relativePath,
        "folder": note.folder,
        "title": note.title,
        "contentHash": note.contentHash,
        "frontmatterJson": note.frontmatterJson,
        "tags": note.tags,
        "wikilinks": note.wikilinks,
        "isPublic": note.isPublic,
        "chunkCount": note.chunkCount,
        "content": content,
        "lastIndexedAt": note.lastIndexedAt.isoformat(),
    }


@router.post("/sync")
async def sync_vault(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> SyncResponse:
    """Trigger full Obsidian vault scan & pgvector re-index with live telemetry."""
    redis_client = getattr(request.app.state, "redis", None)
    handle = await start_run(
        db,
        redis_client,
        trigger_type="vault",
        title="Obsidian Vault · Full Sync",
        active_region="rag",
    )
    await handle.emit(
        "vault_sync",
        "rag",
        "Scanning /vault Markdown files & computing SHA-256 diffs",
        tool_id="obsidian",
        tool_name="sync_vault",
        orbit_id="vault",
        status="running",
    )
    result = await sync_full_vault(db, get_settings().obsidian_vault_path)
    summary = (
        f"Synced {result['synced']} · Updated {result['updated']} · "
        f"Removed {result['removed']} · Unchanged {result['unchanged']}"
    )
    await handle.emit(
        "tool_done",
        "rag",
        summary,
        tool_id="obsidian",
        tool_name="sync_vault",
        orbit_id="vault",
        status="ok" if not result["errors"] else "error",
        payload=result,
    )
    await handle.finish("completed", summary)
    return SyncResponse(**result)


@router.get("/search")
async def search_notes(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    q: str = Query(..., min_length=1),
    limit: int = Query(default=20, ge=1, le=100),
) -> list[dict[str, Any]]:
    query = (
        select(ObsidianNoteIndex)
        .where(ObsidianNoteIndex.title.ilike(f"%{q}%"))
        .order_by(ObsidianNoteIndex.lastIndexedAt.desc())
        .limit(limit)
    )
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": n.id,
            "relativePath": n.relativePath,
            "folder": n.folder,
            "title": n.title,
            "tags": n.tags,
        }
        for n in rows
    ]
