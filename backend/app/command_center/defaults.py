"""Default react-grid-layout compositions for the Agentic Command Center."""

from __future__ import annotations

from typing import Any

DEFAULT_WIDGET_IDS = (
    "micro_apps",
    "calendar_clocks",
    "command_orb",
    "inbox_triage",
    "today_pulse",
    "skills_deck",
    "routines_board",
)

DEFAULT_LAYOUT_LG: list[dict[str, Any]] = [
    {"i": "micro_apps", "x": 0, "y": 0, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "calendar_clocks", "x": 0, "y": 4, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "command_orb", "x": 3, "y": 0, "w": 6, "h": 6, "static": True},
    {"i": "inbox_triage", "x": 9, "y": 0, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "today_pulse", "x": 9, "y": 4, "w": 3, "h": 4, "minW": 2, "minH": 2},
    {"i": "skills_deck", "x": 0, "y": 6, "w": 6, "h": 5, "minW": 4, "minH": 3},
    {"i": "routines_board", "x": 6, "y": 6, "w": 6, "h": 5, "minW": 4, "minH": 3},
]


def default_layout_payload() -> dict[str, Any]:
    return {
        "lg": DEFAULT_LAYOUT_LG,
        "md": DEFAULT_LAYOUT_LG,
        "sm": [
            {"i": wid, "x": 0, "y": i, "w": 12, "h": 4} for i, wid in enumerate(DEFAULT_WIDGET_IDS)
        ],
        "enabledWidgets": list(DEFAULT_WIDGET_IDS),
    }
