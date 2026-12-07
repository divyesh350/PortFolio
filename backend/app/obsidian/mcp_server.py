"""
File: mcp_server.py
Description: Internal Python `mcp` SDK (2.3+) MCPServer exposing Obsidian vault tools & resources.

Responsibilities:
    - Expose `capture_thought`, `append_daily_journal`, `save_research_report`, and
      `search_obsidian_vault` as official MCP tools.
    - Expose vault Markdown notes as `obsidian://note/{relative_path}` MCP resources.

Dependencies:
    - mcp (official Python MCP SDK)

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from typing import Any

from mcp.server.mcpserver import MCPServer

from app.core.config import get_settings
from app.db.session import get_db_manager
from app.obsidian import vault_service

obsidian_mcp = MCPServer("jarvis-obsidian")


@obsidian_mcp.tool()
def mcp_capture_thought(
    title: str,
    content: str,
    folder: str = "00-Inbox/Thoughts",
    tags: list[str] | None = None,
    related_topics: list[str] | None = None,
) -> dict[str, Any]:
    """Capture a thought, idea, or note as a Markdown file in Obsidian `/vault`."""
    vault_root = get_settings().obsidian_vault_path
    return vault_service.capture_thought(
        vault_root,
        title=title,
        content=content,
        folder=folder,
        tags=tags,
        related_topics=related_topics,
    )


@obsidian_mcp.tool()
def mcp_append_daily_journal(entry: str, section: str = "Reflections") -> dict[str, Any]:
    """Append a timestamped reflection into today's Obsidian daily journal note."""
    vault_root = get_settings().obsidian_vault_path
    return vault_service.append_daily_journal(vault_root, entry=entry, section=section)


@obsidian_mcp.tool()
def mcp_save_research_report(
    topic: str,
    summary: str,
    key_findings: list[str],
    sources: list[str],
) -> dict[str, Any]:
    """Save a structured research report into `02-Research/<slug>.md`."""
    vault_root = get_settings().obsidian_vault_path
    return vault_service.save_research_report(
        vault_root,
        topic=topic,
        summary=summary,
        key_findings=key_findings,
        sources=sources,
    )


@obsidian_mcp.tool()
async def mcp_search_obsidian_vault(
    query: str,
    folder: str | None = None,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """Run hybrid vector + pg_trgm retrieval scoped to Obsidian vault notes."""
    maker = get_db_manager().get_active_session_maker()
    async with maker() as session:
        return await vault_service.search_obsidian_vault(session, query, folder=folder, top_k=top_k)


@obsidian_mcp.resource("obsidian://note/{relative_path}")
def read_obsidian_note_resource(relative_path: str) -> str:
    """Read raw Markdown contents of a note strictly inside `/vault`."""
    vault_root = get_settings().obsidian_vault_path
    path = vault_service.resolve_safe_vault_path(vault_root, relative_path)
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8")
