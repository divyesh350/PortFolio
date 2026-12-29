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
    """Return active agent runtime version (`v2` default; explicit `v1` rollback)."""
    raw = os.environ.get("JARVIS_AGENT_RUNTIME", "v2").strip().lower()
    return "v1" if raw == "v1" else "v2"


def agent_v2_enabled() -> bool:
    return agent_runtime_version() == "v2"


def agent_v2_shadow_enabled() -> bool:
    return _flag("JARVIS_AGENT_V2_SHADOW")


def composio_enabled() -> bool:
    return _flag("JARVIS_COMPOSIO_ENABLED")


def context_manager_v2_enabled() -> bool:
    """Enable role-scoped ContextManager + source-linked compaction (Phase 1)."""
    return _flag("JARVIS_CONTEXT_MANAGER_V2")


def interpretation_repair_enabled() -> bool:
    """Allow optional fast structured repair call for degraded STT / high ambiguity (Phase 1)."""
    return _flag("JARVIS_INTERPRETATION_REPAIR")


def dynamic_catalog_mode() -> str:
    """Return canonical capability catalog mode: `off` | `shadow` | `on` (Phase 2)."""
    raw = os.environ.get("JARVIS_DYNAMIC_CATALOG_MODE", "off").strip().lower()
    return raw if raw in {"off", "shadow", "on"} else "off"


def dynamic_mcp_enabled() -> bool:
    """Enable runtime generic MCP + Composio catalog plugins (Phase 6)."""
    return _flag("JARVIS_DYNAMIC_MCP_ENABLED")


def mcp_allow_localhost() -> bool:
    """Allow plain HTTP localhost MCP endpoints strictly for isolated local dev/CI."""
    return _flag("MCP_ALLOW_LOCALHOST")
