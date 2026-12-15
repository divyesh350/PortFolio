"""
File: obsidian_tools.py
Description: Full-power Obsidian Vault operations for AI agents & UI:
             note read/write/append, Canvas (.canvas) generation, bidirectional
             WorkspaceProject <-> Obsidian Hub Note linking, and backlinks lookup.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.life_os import WorkspaceProject
from app.db.models.obsidian import ObsidianNoteIndex
from app.obsidian import vault_service
from app.obsidian.vault_watcher import index_single_note

IST = timezone(timedelta(hours=5, minutes=30))


async def link_note_to_project(
    db: AsyncSession,
    *,
    note_rel_path: str,
    project_ref: str,
) -> dict[str, Any]:
    """Bidirectionally link an Obsidian note with a `WorkspaceProject` and its Hub note."""
    vault_root = get_settings().obsidian_vault_path
    proj = (
        await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == project_ref))
    ).scalar_one_or_none()
    if proj is None:
        proj = (
            await db.execute(
                select(WorkspaceProject).where(WorkspaceProject.title.ilike(f"%{project_ref}%"))
            )
        ).scalar_one_or_none()

    if proj is None:
        return {"ok": False, "error": f"Project '{project_ref}' not found."}

    hub_rel = proj.obsidianPath
    if not hub_rel:
        slug = vault_service.slugify_note_name(proj.title)
        hub_rel = f"06-Projects/{slug}.md"
        proj.obsidianPath = hub_rel

    hub_path = vault_service.resolve_safe_vault_path(vault_root, hub_rel)
    hub_path.parent.mkdir(parents=True, exist_ok=True)
    note_stem = Path(note_rel_path).stem

    if not hub_path.exists():
        hub_md = vault_service.render_markdown_note(
            {
                "title": proj.title,
                "project_id": proj.id,
                "status": proj.status,
                "priority": proj.priority,
                "tags": ["project", "hub"],
                "updated": datetime.now(IST).isoformat(),
            },
            f"# {proj.title}\n\n{proj.summary or ''}\n\n## Linked Notes & Research\n- [[{note_stem}]]\n",
        )
        hub_path.write_text(hub_md, encoding="utf-8")
    else:
        existing = hub_path.read_text(encoding="utf-8", errors="replace")
        wikilink = f"[[{note_stem}]]"
        if wikilink not in existing:
            if "## Linked Notes & Research" in existing:
                existing = existing.rstrip() + f"\n- {wikilink}\n"
            else:
                existing = existing.rstrip() + f"\n\n## Linked Notes & Research\n- {wikilink}\n"
            hub_path.write_text(existing, encoding="utf-8")

    # Also ensure note points back to project hub
    note_path = vault_service.resolve_safe_vault_path(vault_root, note_rel_path)
    if note_path.is_file():
        note_raw = note_path.read_text(encoding="utf-8", errors="replace")
        hub_stem = Path(hub_rel).stem
        if f"[[{hub_stem}]]" not in note_raw:
            note_raw = note_raw.rstrip() + f"\n\n## Project Link\n- [[{hub_stem}]]\n"
            note_path.write_text(note_raw, encoding="utf-8")
        await index_single_note(db, Path(note_rel_path), note_path)

    await index_single_note(db, Path(hub_rel), hub_path)
    await db.commit()
    return {
        "ok": True,
        "projectId": proj.id,
        "projectTitle": proj.title,
        "projectHubPath": hub_rel,
        "linkedNotePath": note_rel_path,
    }


async def save_brainstorm_or_research_note(
    db: AsyncSession,
    *,
    title: str,
    content: str,
    folder: str = "02-Research",
    tags: list[str] | None = None,
    project_ref: str | None = None,
) -> dict[str, Any]:
    """Create a rich Obsidian note (with wikilinks, indexing, and optional project linking)."""
    vault_root = get_settings().obsidian_vault_path
    res = vault_service.capture_thought(
        vault_root,
        title=title,
        content=content,
        folder=folder,
        tags=tags or ["jarvis"],
    )
    rel_path = str(res["relativePath"])
    abs_path = vault_service.resolve_safe_vault_path(vault_root, rel_path)
    await index_single_note(db, Path(rel_path), abs_path)

    link_info = None
    if project_ref:
        link_info = await link_note_to_project(db, note_rel_path=rel_path, project_ref=project_ref)

    return {
        **res,
        "projectLink": link_info,
    }


def create_obsidian_canvas(
    *,
    title: str,
    cards: list[dict[str, str]],
    folder: str = "01-Ideas",
) -> dict[str, Any]:
    """Generate an Obsidian `.canvas` visual board JSON file for brainstorming."""
    vault_root = get_settings().obsidian_vault_path
    slug = vault_service.slugify_note_name(title)
    rel_path = f"{folder.strip('/')}/{datetime.now(IST).strftime('%Y-%m-%d')}-{slug}.canvas"
    target = vault_service.resolve_safe_vault_path(vault_root, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    root_id = uuid4().hex[:12]
    nodes.append(
        {
            "id": root_id,
            "type": "text",
            "text": f"# {title}",
            "x": 0,
            "y": 0,
            "width": 320,
            "height": 120,
        }
    )

    for idx, card in enumerate(cards[:12]):
        nid = uuid4().hex[:12]
        col = idx % 3
        row = (idx // 3) + 1
        nodes.append(
            {
                "id": nid,
                "type": "text",
                "text": f"### {card.get('heading', f'Idea {idx + 1}')}\n{card.get('body', '')}",
                "x": (col - 1) * 360,
                "y": row * 220,
                "width": 320,
                "height": 170,
            }
        )
        edges.append(
            {
                "id": uuid4().hex[:12],
                "fromNode": root_id,
                "fromSide": "bottom",
                "toNode": nid,
                "toSide": "top",
            }
        )

    target.write_text(json.dumps({"nodes": nodes, "edges": edges}, indent=2), encoding="utf-8")
    return {"relativePath": rel_path, "nodeCount": len(nodes)}


async def get_note_backlinks(db: AsyncSession, rel_path: str) -> dict[str, Any]:
    """Return outgoing wikilinks and incoming backlinks for an Obsidian note."""
    note = (
        await db.execute(
            select(ObsidianNoteIndex).where(ObsidianNoteIndex.relativePath == rel_path)
        )
    ).scalar_one_or_none()
    if note is None:
        return {"outgoing": [], "incoming": []}

    stem = Path(rel_path).stem.lower()
    title_low = note.title.lower()
    all_notes = (await db.execute(select(ObsidianNoteIndex).limit(500))).scalars().all()
    incoming: list[dict[str, str]] = []
    for other in all_notes:
        if other.relativePath == rel_path:
            continue
        links_low = [w.lower() for w in (other.wikilinks or [])]
        if stem in links_low or title_low in links_low:
            incoming.append({"relativePath": other.relativePath, "title": other.title})

    return {
        "outgoing": list(note.wikilinks or []),
        "incoming": incoming,
    }
