"""
File: gmail_training_guard.py
Description: Gmail Limited Use helpers — detect and exclude Gmail-derived content from training exports.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from typing import Any

GMAIL_TOOL_PREFIX = "gmail_"
GMAIL_SOURCE = "gmail"


def turn_used_gmail_tools(executed_tools: list[dict[str, Any]] | None) -> bool:
    """Return True when any executed tool in the turn was a Gmail MCP tool."""
    for item in executed_tools or []:
        name = str(item.get("name") or item.get("tool") or "")
        if name.startswith(GMAIL_TOOL_PREFIX) or name == "google_gmail":
            return True
    return False


def metadata_marks_gmail(metadata: dict[str, Any] | None) -> bool:
    """Return True when message metadata tags Gmail-derived untrusted content."""
    if not metadata:
        return False
    sources = metadata.get("untrustedSources") or metadata.get("untrusted_sources") or []
    if isinstance(sources, str):
        sources = [sources]
    return GMAIL_SOURCE in [str(s).lower() for s in sources]


def is_gmail_derived(
    metadata: dict[str, Any] | None,
    *,
    content: str | None = None,
) -> bool:
    """Best-effort classifier for excluding Gmail-sourced rows from training compilers."""
    if metadata_marks_gmail(metadata):
        return True
    lower = (content or "").lower()
    return bool(
        content
        and "@" in content
        and "gmail" in lower
        and len(content) > 200
        and any(kw in lower for kw in ("subject:", "from:", "message-id", "inbox"))
    )


def filter_gmail_jarvis_messages(
    messages: list[Any],
) -> list[Any]:
    """Drop JarvisMessage ORM rows tagged with Gmail untrusted sources."""
    kept: list[Any] = []
    for msg in messages:
        meta = getattr(msg, "metadataJson", None) or {}
        if is_gmail_derived(meta, content=getattr(msg, "content", "")[:800]):
            continue
        kept.append(msg)
    return kept
