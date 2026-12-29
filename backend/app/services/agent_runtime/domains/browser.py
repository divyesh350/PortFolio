"""
File: browser.py
Description: Worker-scoped Browser capability adapter metadata & read/proposal separation.

Notes:
    Playwright remains isolated inside `jarvis-worker` (`INSTALL_PLAYWRIGHT=true`).
    This adapter never imports Playwright into the API or frontend layers.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from typing import Any

from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


def build_browser_inspect_request(*, url: str, objective: str) -> dict[str, Any] | ToolResult:
    """Validate safe HTTP(S) target URL before enqueueing worker browser inspection."""
    clean = (url or "").strip()
    if not clean.startswith(("https://", "http://")):
        return ToolResult(
            call_id="browser_inspect",
            tool="browser_inspect",
            status="blocked",
            error_code=ToolErrorCode.POLICY_DENIED,
            user_message="Only http:// and https:// URLs may be inspected.",
        )
    return {"url": clean, "objective": (objective or "").strip()[:400], "readOnly": True}
