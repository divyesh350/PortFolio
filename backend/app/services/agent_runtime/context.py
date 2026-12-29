"""
File: context.py
Description: Versioned prompt loader and scoped context assembler adapter for JARVIS 2.0.

Responsibilities:
    - Load versioned lead/specialist prompt templates from `prompts/`.
    - Wrap untrusted retrieved content (web, email, notes, tool outputs) cleanly so model
      instructions cannot be overridden by prompt injection (A30).
    - Assemble bounded context dictionary honoring `WritePolicy`, timezone, and temporary chat.

Dependencies:
    - app.services.agent_runtime.contracts

Used by:
    - agent_runtime/{graph,run_service}.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import html
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from app.services.agent_runtime.contracts import WritePolicy

_PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"


def load_prompt(name: str = "lead_v2") -> str:
    """Load a versioned system prompt template by basename."""
    path = _PROMPTS_DIR / f"{name}.md"
    if not path.is_file():
        raise FileNotFoundError(f"Prompt template not found: {name}")
    return path.read_text(encoding="utf-8").strip()


def wrap_untrusted_data(label: str, content: str, *, max_chars: int = 8_000) -> str:
    """Isolate external or retrieved text inside `<untrusted_data>` markers."""
    safe_label = html.escape(label, quote=True)[:64]
    trimmed = (content or "")[:max_chars]
    # Escape closing tag sequences to prevent tag breakout.
    sanitized = trimmed.replace("</untrusted_data>", "&lt;/untrusted_data&gt;")
    return f'<untrusted_data source="{safe_label}">\n{sanitized}\n</untrusted_data>'


def assemble_v2_context(
    *,
    prompt_name: str = "lead_v2",
    timezone_name: str = "Asia/Kolkata",
    profile_summary: str = "",
    facts: list[dict[str, Any]] | None = None,
    thread: list[dict[str, str]] | None = None,
    prior_conversations: list[dict[str, Any]] | None = None,
    active_tasks: list[dict[str, Any]] | None = None,
    available_tools: list[dict[str, Any]] | None = None,
    policy: WritePolicy | None = None,
    now_utc: datetime | None = None,
    max_tools: int = 12,
) -> dict[str, Any]:
    """Build bounded, typed context snapshot without global mutable state.

    Tool manifests are capped at `max_tools` (pilot default 12) so large catalogs
    never bloat prompts before dynamic discovery shortlisting runs.
    """
    tz = ZoneInfo(timezone_name or "Asia/Kolkata")
    current = (now_utc or datetime.now(tz)).astimezone(tz)
    bounded_tools = list(available_tools or [])[: max(0, int(max_tools))]
    return {
        "instructions": load_prompt(prompt_name),
        "asOf": current.isoformat(),
        "timezone": tz.key,
        "profile": profile_summary.strip(),
        "facts": list(facts or [])[:12],
        "thread": list(thread or [])[-24:],
        "priorConversations": list(prior_conversations or [])[:4],
        "activeTasks": list(active_tasks or [])[:8],
        "availableTools": bounded_tools,
        "policy": (policy or WritePolicy()).model_dump(mode="json"),
    }
