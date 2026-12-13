"""Default SaaS HQ command-center grid (owner_api only)."""

from __future__ import annotations

from typing import Any

OWNER_HQ_WIDGET_IDS = (
    "micro_apps",
    "tenant_funnel",
    "command_orb",
    "browser_fleet",
    "platform_pulse",
    "owner_skills_deck",
    "routines_board",
)

OWNER_HQ_LAYOUT_LG: list[dict[str, Any]] = [
    {"i": "micro_apps", "x": 0, "y": 0, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "tenant_funnel", "x": 0, "y": 4, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "command_orb", "x": 3, "y": 0, "w": 6, "h": 6, "static": True},
    {"i": "browser_fleet", "x": 9, "y": 0, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "platform_pulse", "x": 9, "y": 4, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "owner_skills_deck", "x": 0, "y": 6, "w": 6, "h": 5, "minW": 4, "minH": 3},
    {"i": "routines_board", "x": 6, "y": 6, "w": 6, "h": 5, "minW": 4, "minH": 3},
]


def owner_hq_default_layout() -> dict[str, Any]:
    return {
        "lg": OWNER_HQ_LAYOUT_LG,
        "md": OWNER_HQ_LAYOUT_LG,
        "sm": [
            {"i": wid, "x": 0, "y": i, "w": 12, "h": 4} for i, wid in enumerate(OWNER_HQ_WIDGET_IDS)
        ],
        "enabledWidgets": list(OWNER_HQ_WIDGET_IDS),
    }
