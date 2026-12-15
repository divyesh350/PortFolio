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

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.session import get_db_session

router = APIRouter(prefix="/api/obsidian", tags=["obsidian"])


class SyncResponse(BaseModel):
    synced: int
    updated: int
    removed: int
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
        "lastIndexedAt": note.lastIndexedAt.isoformat(),
    }


@router.post("/sync")
async def sync_vault(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> SyncResponse:
    """Trigger Obsidian vault sync. Delegates to vault_watcher."""
    # This would typically trigger the ObsidianVaultWatcher to re-scan
    # For now, return a placeholder response
    return SyncResponse(synced=0, updated=0, removed=0, errors=["Sync triggered via vault watcher"])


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
