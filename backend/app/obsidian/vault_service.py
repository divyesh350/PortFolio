"""
File: vault_service.py
Description: Shared-volume Obsidian Markdown writer, YAML frontmatter parser, heading-aware
             chunker, [[wikilink]] discovery, and hybrid search tools for JARVIS v11.

Responsibilities:
    - Enforce vault taxonomy & Single-Source Memory Split (zero tasks/habits/finance in Markdown).
    - Write clean Markdown notes with YAML frontmatter and auto-discovered [[wikilinks]].
    - Split notes into ~800-char Markdown-heading-aware chunks (120-char overlap).
    - Expose `capture_thought`, `append_daily_journal`, `save_research_report`,
      and `search_obsidian_vault`.

Dependencies:
    - pyyaml
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import re
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from stat import S_IMODE
from tempfile import NamedTemporaryFile
from typing import Any
from uuid import uuid4

import yaml
from sqlalchemy.ext.asyncio import AsyncSession

from app.rag.hybrid_retriever import hybrid_retrieve

IST = timezone(timedelta(hours=5, minutes=30))

VAULT_FOLDERS: tuple[str, ...] = (
    "00-Inbox/Thoughts",
    "01-Ideas",
    "02-Research",
    "03-Study",
    "04-Decisions",
    "05-Journals",
    "06-Projects",
    "99-JARVIS/Dossier",
    "99-JARVIS/Archives",
)

_WIKILINK_RE = re.compile(r"\[\[([^\]|]+)(?:\|[^\]]+)?\]\]")
_HEADING_RE = re.compile(r"^(#{1,6}\s+.+)$", re.MULTILINE)


@dataclass(frozen=True, slots=True)
class ParsedMarkdownNote:
    """Parsed YAML frontmatter + Markdown body + extracted links."""

    title: str
    frontmatter: dict[str, Any]
    tags: list[str]
    category: str
    is_public: bool
    wikilinks: list[str]
    body: str


def slugify_note_name(title: str) -> str:
    """Convert note title into clean filename stem."""
    cleaned = re.sub(r"[^a-zA-Z0-9\s_-]+", "", title).strip()
    cleaned = re.sub(r"\s+", "-", cleaned).strip("-")
    return cleaned[:90] or "note"


def resolve_tenant_vault_root(
    base_vault_root: str | Path,
    tenant_id: str | None = None,
) -> Path:
    """Return single-user vault root path (kept signature for compatibility)."""
    del tenant_id
    return Path(base_vault_root)


def resolve_safe_vault_path(vault_root: str | Path, relative_path: str) -> Path:
    """Resolve a path strictly inside `vault_root`, blocking traversal outside `/vault`."""
    root = Path(vault_root).resolve()
    candidate = (root / relative_path.lstrip("/")).resolve()
    if candidate != root and root not in candidate.parents:
        raise ValueError(f"Path escapes vault root: {relative_path}")
    return candidate


def parse_markdown_note(raw_text: str, fallback_title: str = "Untitled") -> ParsedMarkdownNote:
    """Parse YAML frontmatter (`--- ... ---`), title, tags, is_public, and wikilinks."""
    frontmatter: dict[str, Any] = {}
    body = raw_text

    if raw_text.startswith(("---\n", "---\r\n")):
        lines = raw_text.splitlines(keepends=True)
        end_idx: int | None = None
        for idx in range(1, len(lines)):
            if lines[idx].strip() == "---":
                end_idx = idx
                break
        if end_idx is not None:
            yaml_text = "".join(lines[1:end_idx])
            body = "".join(lines[end_idx + 1 :])
            loaded = yaml.safe_load(yaml_text)
            if isinstance(loaded, dict):
                frontmatter = loaded

    title = str(frontmatter.get("title") or "").strip()
    if not title:
        h1_match = re.search(r"^#\s+(.+)$", body, re.MULTILINE)
        title = h1_match.group(1).strip() if h1_match else fallback_title

    raw_tags = frontmatter.get("tags") or []
    if isinstance(raw_tags, str):
        tags = [t.strip().lstrip("#").lower() for t in raw_tags.split(",") if t.strip()]
    elif isinstance(raw_tags, list):
        tags = [str(t).strip().lstrip("#").lower() for t in raw_tags if str(t).strip()]
    else:
        tags = []

    category = str(frontmatter.get("category") or "obsidian").strip().lower()
    is_public = bool(frontmatter.get("is_public", False))
    wikilinks = list(dict.fromkeys(m.group(1).strip() for m in _WIKILINK_RE.finditer(body)))

    return ParsedMarkdownNote(
        title=title,
        frontmatter=frontmatter,
        tags=tags,
        category=category,
        is_public=is_public,
        wikilinks=wikilinks,
        body=body.strip(),
    )


def render_markdown_note(frontmatter: dict[str, Any], body: str) -> str:
    """Render clean Markdown with YAML frontmatter block."""
    yaml_str = yaml.safe_dump(frontmatter, sort_keys=False, allow_unicode=True).strip()
    return f"---\n{yaml_str}\n---\n\n{body.strip()}\n"


def chunk_markdown_heading_aware(
    text: str,
    *,
    max_chars: int = 800,
    overlap: int = 120,
) -> list[str]:
    """Split Markdown into ~800-char chunks respecting headings with 120-char overlap."""
    clean = text.strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]

    parts = _HEADING_RE.split(clean)
    sections: list[str] = []
    current_heading = ""
    buf = ""
    for part in parts:
        if not part:
            continue
        if _HEADING_RE.match(part.strip()):
            if buf.strip():
                sections.append(buf.strip())
            current_heading = part.strip()
            buf = current_heading + "\n"
        else:
            buf += part
    if buf.strip():
        sections.append(buf.strip())

    chunks: list[str] = []
    step = max(200, max_chars - overlap)
    for sec in sections:
        if len(sec) <= max_chars:
            chunks.append(sec)
            continue
        heading_prefix = sec.splitlines()[0] + "\n" if sec.startswith("#") else ""
        start = 0
        while start < len(sec):
            end = min(len(sec), start + max_chars)
            piece = sec[start:end].strip()
            if start > 0 and heading_prefix and not piece.startswith("#"):
                piece = heading_prefix + piece
            if piece:
                chunks.append(piece)
            if end >= len(sec):
                break
            start += step
    return chunks


def discover_wikilinks(
    vault_root: str | Path,
    content: str,
    related_topics: list[str] | None = None,
) -> list[str]:
    """Scan existing `/vault` note names and return matching `[[Note Name]]` links."""
    root = Path(vault_root)
    if not root.exists():
        return []

    stems: dict[str, str] = {}
    for md_path in root.rglob("*.md"):
        rel = md_path.relative_to(root).as_posix()
        if rel.startswith((".obsidian/", ".trash/", "99-JARVIS/Dossier/")):
            continue
        stem = md_path.stem
        if len(stem) >= 3:
            stems[stem.lower()] = stem

    search_blob = (content + " " + " ".join(related_topics or [])).lower()
    matched: list[str] = []
    for lower_stem, display_stem in stems.items():
        token = lower_stem.replace("-", " ")
        if lower_stem in search_blob or (len(token) >= 4 and token in search_blob):
            matched.append(display_stem)
        if len(matched) >= 6:
            break
    return matched


def write_note_atomic(path: Path, content: str) -> None:
    """Replace a vault file only after its complete contents are available."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(content)
            file.close()
            with suppress(FileNotFoundError):
                temporary.chmod(S_IMODE(path.stat().st_mode))
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def capture_thought(
    vault_root: str | Path,
    *,
    title: str,
    content: str,
    folder: str = "00-Inbox/Thoughts",
    tags: list[str] | None = None,
    related_topics: list[str] | None = None,
) -> dict[str, Any]:
    """Create a formatted Markdown note in `/vault` with YAML frontmatter and [[wikilinks]]."""
    safe_folder = folder.strip("/") or "00-Inbox/Thoughts"
    if safe_folder.startswith("99-JARVIS"):
        raise ValueError("Cannot write user thoughts into system-managed 99-JARVIS/ directory.")

    now_ist = datetime.now(IST)
    stem = slugify_note_name(title)
    rel_path = f"{safe_folder}/{now_ist.strftime('%Y-%m-%d')}-{stem}-{uuid4().hex[:12]}.md"
    target = resolve_safe_vault_path(vault_root, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    links = discover_wikilinks(vault_root, f"{title} {content}", related_topics)
    frontmatter = {
        "title": title.strip(),
        "tags": sorted({*(tags or []), "jarvis-captured"}),
        "category": safe_folder.split("/")[-1].lower(),
        "is_public": False,
        "updated": now_ist.isoformat(),
    }
    links_section = (
        "\n\n## Related Notes\n" + "\n".join(f"- [[{link}]]" for link in links) if links else ""
    )
    markdown = render_markdown_note(
        frontmatter,
        f"# {title.strip()}\n\n{content.strip()}{links_section}",
    )
    write_note_atomic(target, markdown)
    return {"relative_path": rel_path, "title": title.strip(), "wikilinks": links}


def append_daily_journal(
    vault_root: str | Path,
    *,
    entry: str,
    section: str = "Reflections",
) -> dict[str, Any]:
    """Append timestamped thought/reflection into `05-Journals/YYYY/YYYY-MM-DD.md`."""
    now_ist = datetime.now(IST)
    rel_path = f"05-Journals/{now_ist.strftime('%Y')}/{now_ist.strftime('%Y-%m-%d')}.md"
    target = resolve_safe_vault_path(vault_root, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    stamp = now_ist.strftime("%H:%M IST")
    bullet = f"- **{stamp}:** {entry.strip()}\n"

    if not target.exists():
        fm = {
            "title": f"Daily Journal {now_ist.strftime('%Y-%m-%d')}",
            "tags": ["journal", "daily"],
            "category": "journal",
            "is_public": False,
            "updated": now_ist.isoformat(),
        }
        target.write_text(
            render_markdown_note(
                fm,
                f"# Daily Journal — {now_ist.strftime('%Y-%m-%d')}\n\n## {section}\n{bullet}",
            ),
            encoding="utf-8",
        )
    else:
        existing = target.read_text(encoding="utf-8")
        sec_header = f"## {section}"
        if sec_header in existing:
            idx = existing.index(sec_header) + len(sec_header)
            updated = existing[:idx] + "\n" + bullet + existing[idx:].lstrip("\n")
            target.write_text(updated, encoding="utf-8")
        else:
            with target.open("a", encoding="utf-8") as handle:
                handle.write(f"\n{sec_header}\n{bullet}")

    return {"relative_path": rel_path, "section": section, "timestamp": stamp}


def save_research_report(
    vault_root: str | Path,
    *,
    topic: str,
    summary: str,
    key_findings: list[str],
    sources: list[str],
) -> dict[str, Any]:
    """Persist structured research report into `02-Research/<slug>.md`."""
    now_ist = datetime.now(IST)
    slug = slugify_note_name(topic).lower()
    rel_path = f"02-Research/{slug}.md"
    target = resolve_safe_vault_path(vault_root, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    findings_md = "\n".join(f"- {item.strip()}" for item in key_findings if item.strip())
    sources_md = "\n".join(f"- {src.strip()}" for src in sources if src.strip())
    frontmatter = {
        "title": topic.strip(),
        "tags": ["research", "jarvis"],
        "category": "research",
        "is_public": False,
        "updated": now_ist.isoformat(),
    }
    body = (
        f"# {topic.strip()}\n\n"
        f"## Summary\n{summary.strip()}\n\n"
        f"## Key Findings\n{findings_md or '- None recorded'}\n\n"
        f"## Sources\n{sources_md or '- Internal analysis'}"
    )
    write_note_atomic(target, render_markdown_note(frontmatter, body))
    return {"relative_path": rel_path, "title": topic.strip()}


async def search_obsidian_vault(
    db: AsyncSession,
    query: str,
    *,
    folder: str | None = None,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """Run hybrid vector + pg_trgm retrieval scoped strictly to `sourceType='obsidian'`."""
    chunks = await hybrid_retrieve(
        db,
        query,
        top_k=max(top_k * 2, top_k),
        public_only=False,
        source_type_filter="obsidian",
    )
    prefix = (folder or "").strip("/")
    results: list[dict[str, Any]] = []
    for chunk in chunks:
        ref = chunk.source_ref or ""
        if prefix and not ref.startswith(prefix):
            continue
        results.append(
            {
                "relative_path": ref,
                "title": chunk.title,
                "excerpt": chunk.content[:400],
                "score": round(chunk.score, 4),
            }
        )
        if len(results) >= top_k:
            break
    return results
