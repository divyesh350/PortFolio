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
