"""Shared swarm contracts, limits, and settings."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

SwarmMode = Literal["off", "auto"]

MAX_STEPS = 5
MIN_STEPS = 2
MAX_CONCURRENT = 3
MAX_STEP_ATTEMPTS = 2
SWARM_TIMEOUT_SEC = 240
SWARM_KIND = "swarm"
SWARM_PREFIX_RE = re.compile(r"^/swarm\b[:\s]*", re.I)

ALLOWED_AGENT_IDS = frozenset(
    {
        "research",
        "life_os",
        "obsidian",
        "strategy",
        "conversation",
        "auto",
        "workspace",
        "gmail",
    }
)
READ_ONLY_WORKER_TOOLS = frozenset(
    {
        "life_os_read",
        "workspace_read",
        "gmail_check_attention",
        "research",
        "web_search",
        "search_news",
        "scrape_website",
        "obsidian_read_note",
        "obsidian_search_vault",
    }
)
WRITE_TOOL_NAMES = frozenset(
    {
        "workspace_propose",
        "propose_crud",
        "gmail_propose_send",
        "browser_open_or_apply",
        "obsidian_save_note",
        "obsidian_create_canvas",
        "obsidian_link_project",
    }
)

PLAN_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "steps": {
            "type": "array",
            "minItems": MIN_STEPS,
            "maxItems": MAX_STEPS,
            "items": {
                "type": "object",
                "properties": {
                    "key": {"type": "string"},
                    "agentId": {"type": "string"},
                    "objective": {"type": "string"},
                    "brief": {"type": "string"},
                    "outputFormat": {"type": "string"},
                    "doneWhen": {"type": "string"},
                    "dependsOn": {"type": "array", "items": {"type": "string"}},
                },
                "required": [
                    "key",
                    "agentId",
                    "objective",
                    "brief",
                    "outputFormat",
                    "doneWhen",
                    "dependsOn",
                ],
                "additionalProperties": False,
            },
        }
    },
    "required": ["steps"],
    "additionalProperties": False,
}


@dataclass(frozen=True, slots=True)
class SwarmStepPlan:
    key: str
    agent_id: str
    objective: str
    brief: str
    output_format: str
    done_when: str
    depends_on: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class SwarmPlan:
    steps: tuple[SwarmStepPlan, ...]
    prohibitions: tuple[str, ...] = ()
    prompt: str = ""


@dataclass(frozen=True, slots=True)
class SwarmSettings:
    mode: SwarmMode = "off"

    @staticmethod
    def from_preferences(raw: dict[str, Any] | None) -> SwarmSettings:
        if not isinstance(raw, dict):
            return SwarmSettings()
        swarm = raw.get("swarm") if isinstance(raw.get("swarm"), dict) else raw
        if not isinstance(swarm, dict):
            return SwarmSettings()
        mode = swarm.get("mode", "off")
        if mode not in ("off", "auto"):
            mode = "off"
        return SwarmSettings(mode=mode)  # type: ignore[arg-type]

    def to_preferences_fragment(self) -> dict[str, Any]:
        return {"mode": self.mode}


@dataclass
class AssignedModel:
    provider: str
    model_id: str
    label: str = ""


@dataclass
class StepRuntime:
    key: str
    status: str = "pending"
    attempt: int = 0
    model: str | None = None
    output: str = ""
    error: str | None = None
    sources: list[str] = field(default_factory=list)
