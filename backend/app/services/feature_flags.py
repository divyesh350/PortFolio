"""Feature flags for frameworks rollout. Defaults stay off until each gate passes."""

from __future__ import annotations

import os


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def langchain_draft_edits_enabled() -> bool:
    return _flag("LANGCHAIN_DRAFT_EDITS")


def langgraph_task_review_enabled() -> bool:
    return _flag("LANGGRAPH_TASK_REVIEW")


def obscura_enabled() -> bool:
    return _flag("OBSCURA_ENABLED")


def agent_runtime_version() -> str:
    """Return active agent runtime version (`v1` default; opt-in `v2`)."""
    raw = os.environ.get("JARVIS_AGENT_RUNTIME", "v1").strip().lower()
    return "v2" if raw == "v2" else "v1"


def agent_v2_enabled() -> bool:
    return agent_runtime_version() == "v2"


def agent_v2_shadow_enabled() -> bool:
    return _flag("JARVIS_AGENT_V2_SHADOW")


def composio_enabled() -> bool:
    return _flag("JARVIS_COMPOSIO_ENABLED")
