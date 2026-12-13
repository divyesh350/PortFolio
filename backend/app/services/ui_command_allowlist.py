"""Allowlisted ui_command actions and routes for HUD security."""

from __future__ import annotations

import re
from typing import Any

ALLOWED_ACTIONS = frozenset(
    {
        "open_artifact",
        "open_briefing",
        "open_schedule",
        "open_browser_dock",
        "open_external_url",
        "open_route",
        "focus_widget",
        "close_modal",
    }
)

TENANT_ROUTE_RE = re.compile(
    r"^/(chat|brain|goals|workspace|habits|finance|career|schedules|settings|usage)$"
)
ADMIN_ROUTE_RE = re.compile(r"^/admin/")


def sanitize_ui_command(payload: dict[str, Any], *, hq_mode: bool = False) -> dict[str, Any] | None:
    action = str(payload.get("action") or "").strip()
    if action not in ALLOWED_ACTIONS:
        return None
    if action == "open_external_url":
        url = str(payload.get("url") or "").strip()
        if not url.startswith("https://") or len(url) > 2000:
            return None
        return {
            "commandId": str(payload.get("commandId") or "uic_unknown"),
            "action": action,
            "label": str(payload.get("label") or "Open link")[:120],
            "url": url,
        }
    route = payload.get("route")
    if route is not None:
        route_s = str(route)
        if route_s.startswith(("http://", "https://")):
            return None
        if not TENANT_ROUTE_RE.match(route_s) and not (hq_mode and ADMIN_ROUTE_RE.match(route_s)):
            return None
    clean = {
        "commandId": str(payload.get("commandId") or "uic_unknown"),
        "action": action,
        "label": str(payload.get("label") or action.replace("_", " ").title()),
    }
    for key in ("artifactId", "route", "widgetId"):
        if payload.get(key):
            clean[key] = str(payload[key])
    return clean
