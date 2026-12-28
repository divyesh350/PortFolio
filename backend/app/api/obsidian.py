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

from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.utils import owned, resolve_account_scope
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.session import get_db_session
from app.obsidian.vault_service import resolve_safe_vault_path, write_note_atomic
from app.obsidian.vault_watcher import index_single_note, sync_full_vault
from app.obsidian.wiki_compiler import compile_wiki_incremental
from app.services.obsidian_tools import (
    get_note_backlinks,
    link_note_to_project,
    save_brainstorm_or_research_note,
    suggest_note_metadata,
)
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
    scope = resolve_account_scope()
    query = (
        select(ObsidianNoteIndex)
        .where(*owned(ObsidianNoteIndex, scope))
        .order_by(ObsidianNoteIndex.folder.asc(), ObsidianNoteIndex.title.asc())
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
    offset: int = Query(default=0, ge=0),
    max_chars: int = Query(default=64000, ge=1000, le=500000),
) -> dict[str, Any]:
    scope = resolve_account_scope()
    note = (
        await db.execute(
            select(ObsidianNoteIndex).where(
                *owned(ObsidianNoteIndex, scope),
                ObsidianNoteIndex.relativePath == path,
            )
        )
    ).scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    content: str | None = None
    total_chars = 0
    truncated = False
    try:
        vault_path = resolve_safe_vault_path(get_settings().obsidian_vault_path, note.relativePath)
        if vault_path.is_file():
            full_text = vault_path.read_text(encoding="utf-8", errors="replace")
            total_chars = len(full_text)
            sliced = full_text[offset : offset + max_chars]
            content = sliced
            truncated = (offset + len(sliced)) < total_chars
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
        "offset": offset,
        "totalChars": total_chars,
        "truncated": truncated,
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
    scope = resolve_account_scope()
    query = (
        select(ObsidianNoteIndex)
        .where(
            *owned(ObsidianNoteIndex, scope),
            ObsidianNoteIndex.title.ilike(f"%{q}%"),
        )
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


class NoteCreateRequest(BaseModel):
    title: str
    content: str
    folder: str = "00-Inbox/Thoughts"
    tags: list[str] = []
    projectRef: str | None = None
    useAsMemory: bool = True


class SuggestTitleRequest(BaseModel):
    content: str
    prompt: str | None = None


class NoteUpdateRequest(BaseModel):
    content: str


class LinkProjectRequest(BaseModel):
    noteRelPath: str
    projectRef: str


@router.post("/suggest-title")
async def suggest_obsidian_title(
    payload: SuggestTitleRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, str]:
    """Suggest a clean note title and target folder for an AI reply or research block."""
    return suggest_note_metadata(payload.content, prompt=payload.prompt)


@router.post("/notes", status_code=201)
async def create_obsidian_note(
    payload: NoteCreateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create a new Markdown note in Obsidian and optionally link to a Life OS project."""
    try:
        return await save_brainstorm_or_research_note(
            db,
            title=payload.title,
            content=payload.content,
            folder=payload.folder,
            tags=payload.tags,
            project_ref=payload.projectRef,
            use_as_memory=payload.useAsMemory,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail=f"Failed to write note to Obsidian vault: {exc}"
        ) from exc


@router.put("/notes/{path:path}")
async def update_obsidian_note(
    path: str,
    payload: NoteUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Update raw Markdown of an existing note inside `/vault` and re-index."""
    vault_root = get_settings().obsidian_vault_path
    try:
        target = resolve_safe_vault_path(vault_root, path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    write_note_atomic(target, payload.content)
    await index_single_note(db, Path(path), target)
    await db.commit()
    return {"ok": True, "relativePath": path}


@router.get("/backlinks/{path:path}")
async def note_backlinks(
    path: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return outgoing wikilinks and incoming backlinks for a note."""
    return await get_note_backlinks(db, path)


@router.post("/link-project")
async def link_obsidian_project(
    payload: LinkProjectRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Bidirectionally link an Obsidian note with a WorkspaceProject hub note."""
    return await link_note_to_project(
        db,
        note_rel_path=payload.noteRelPath,
        project_ref=payload.projectRef,
    )


@router.post("/wiki/compile")
async def compile_wiki(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Compile `10-Raw/` notes into `20-Wiki/` living wiki pages."""
    return await compile_wiki_incremental(db)
