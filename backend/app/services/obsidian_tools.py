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
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.life_os import WorkspaceProject
from app.db.models.obsidian import ObsidianNoteIndex
from app.obsidian import vault_service
from app.obsidian.vault_watcher import index_single_note
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)

IST = timezone(timedelta(hours=5, minutes=30))


async def link_note_to_project(
    db: AsyncSession,
    *,
    note_rel_path: str,
    project_ref: str,
) -> dict[str, Any]:
    """Bidirectionally link an Obsidian note with a `WorkspaceProject` and its Hub note."""
    vault_root = get_settings().obsidian_vault_path
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope()
    proj = (
        await db.execute(
            select(WorkspaceProject).where(
                WorkspaceProject.id == project_ref, *owned(WorkspaceProject, scope)
            )
        )
    ).scalar_one_or_none()
    if proj is None:
        proj = (
            await db.execute(
                select(WorkspaceProject).where(
                    WorkspaceProject.title.ilike(f"%{project_ref}%"),
                    *owned(WorkspaceProject, scope),
                )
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


def suggest_note_metadata(content: str, prompt: str | None = None) -> dict[str, str]:
    """Suggest a concise Obsidian note title and folder from AI output or prompt."""
    candidate = ""
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(("|---", "```")):
            continue
        # Strip markdown headings, bold, links, and table pipes
        cleaned = re.sub(r"^#+\s*", "", stripped)
        cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", cleaned)
        cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
        cleaned = cleaned.replace("|", " ").strip(" -*:")
        if len(cleaned) >= 4:
            candidate = cleaned
            break

    if not candidate and prompt:
        candidate = re.sub(r"[^\w\s-]", " ", prompt).strip()

    if len(candidate) > 64:
        candidate = candidate[:61].rstrip() + "..."
    if not candidate:
        candidate = f"JARVIS Note {datetime.now(IST).strftime('%Y-%m-%d %H:%M')}"

    low = f"{prompt or ''} {content[:400]}".lower()
    if any(k in low for k in ("idea", "brainstorm", "concept")):
        folder = "01-Ideas"
    elif any(k in low for k in ("project", "roadmap", "milestone")):
        folder = "03-Projects"
    else:
        folder = "02-Research"

    return {"title": candidate, "folder": folder}


async def _index_note_as_ai_memory(
    db: AsyncSession,
    *,
    title: str,
    content: str,
    rel_path: str,
) -> bool:
    """Persist an Obsidian note into scoped `KnowledgeEmbedding` chunks so JARVIS recalls it."""
    from app.core.utils import resolve_account_scope
    from app.db.session import commit_and_rescope

    scope = resolve_account_scope()
    await db.execute(
        update(KnowledgeEmbedding)
        .where(
            KnowledgeEmbedding.tenantId == scope.tenant_id,
            KnowledgeEmbedding.ownerId == scope.owner_id,
            KnowledgeEmbedding.sourceType == "obsidian_note",
            KnowledgeEmbedding.sourceRef == rel_path,
            KnowledgeEmbedding.isActive.is_(True),
        )
        .values(isActive=False)
    )
    chunks = vault_service.chunk_markdown_heading_aware(content, max_chars=2400, overlap=200) or [
        content
    ]
    for idx, chunk in enumerate(chunks):
        chunk_body = (
            f"{title} (part {idx + 1}/{len(chunks)})\n\n{chunk}".strip()
            if len(chunks) > 1
            else f"{title}\n\n{chunk}".strip()
        )
        vec = await generate_gemini_embedding(db, chunk_body)
        db.add(
            KnowledgeEmbedding(
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                title=title[:140],
                content=chunk_body,
                category="obsidian",
                kind="fact",
                sourceType="obsidian_note",
                sourceRef=rel_path,
                isPublic=False,
                ingestStatus="ready" if vec is not None else "embedding_failed",
                embeddingModel=LOCKED_EMBEDDING_MODEL,
                dimensions=LOCKED_EMBEDDING_DIMS,
                isActive=True,
                embedding=vec,
            )
        )
    await commit_and_rescope(db, tenant_id=scope.tenant_id, owner_id=scope.owner_id)
    return True


async def save_brainstorm_or_research_note(
    db: AsyncSession,
    *,
    title: str,
    content: str,
    folder: str = "02-Research",
    tags: list[str] | None = None,
    project_ref: str | None = None,
    use_as_memory: bool = True,
) -> dict[str, Any]:
    """Create a rich Obsidian note (with wikilinks, indexing, project linking, and AI memory)."""
    vault_root = get_settings().obsidian_vault_path
    res = vault_service.capture_thought(
        vault_root,
        title=title,
        content=content,
        folder=folder,
        tags=tags or ["jarvis"],
    )
    rel_path = str(res.get("relativePath") or res.get("relative_path") or "")
    if not rel_path:
        raise ValueError("Failed to determine relative path for saved Obsidian note.")
    abs_path = vault_service.resolve_safe_vault_path(vault_root, rel_path)
    await index_single_note(db, Path(rel_path), abs_path)

    link_info = None
    if project_ref:
        link_info = await link_note_to_project(db, note_rel_path=rel_path, project_ref=project_ref)

    memory_indexed = False
    if use_as_memory:
        memory_indexed = await _index_note_as_ai_memory(
            db, title=title, content=content, rel_path=rel_path
        )

    return {
        **res,
        "relativePath": rel_path,
        "projectLink": link_info,
        "memoryIndexed": memory_indexed,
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
    """Return outgoing wikilinks and incoming backlinks for a scoped Obsidian note."""
    from app.core.utils import owned, resolve_account_scope

    scope = resolve_account_scope()
    note = (
        await db.execute(
            select(ObsidianNoteIndex).where(
                *owned(ObsidianNoteIndex, scope),
                ObsidianNoteIndex.relativePath == rel_path,
            )
        )
    ).scalar_one_or_none()
    if note is None:
        return {"outgoing": [], "incoming": []}

    stem = Path(rel_path).stem.lower()
    title_low = note.title.lower()
    all_notes = (
        (
            await db.execute(
                select(ObsidianNoteIndex).where(*owned(ObsidianNoteIndex, scope)).limit(500)
            )
        )
        .scalars()
        .all()
    )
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
