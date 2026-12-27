"""
File: extract_tool_schemas.py
Description: Extracts canonical agent definitions, callable tool JSON schemas,
             write/approval rules, swarm constraints, and run states directly from
             the JARVIS backend codebase into `ml/configs/tool_schemas.json`.

Responsibilities:
    - Import real backend registries without opening DB/Redis connections.
    - Annotate each tool with read/write/approval metadata.
    - Persist deterministic JSON schema manifest used by dataset validators and evals.

Dependencies:
    - backend/app/services/agent_registry.py
    - backend/app/services/neural/routing.py
    - backend/app/services/swarm/types.py
    - backend/app/services/run_state.py

Used by:
    - ml/teacher/schema.py
    - ml/teacher/validators.py
    - ml/tests/test_tool_schemas.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
OUTPUT_PATH = REPO_ROOT / "ml" / "configs" / "tool_schemas.json"

APPROVAL_GATED_TOOLS = frozenset(
    {
        "propose_crud",
        "workspace_propose",
        "gmail_propose_send",
        "browser_open_or_apply",
    }
)


def extract_manifest() -> dict[str, Any]:
    """Read authoritative tool/agent contracts from the live backend modules."""
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    from app.services.agent_registry import AGENT_SPECS, AGENT_TOOL_NAMES
    from app.services.neural.routing import _TOOL_DECLARATIONS
    from app.services.run_state import _CANONICAL
    from app.services.swarm.types import (
        ALLOWED_AGENT_IDS,
        MAX_STEPS,
        MIN_STEPS,
        PLAN_JSON_SCHEMA,
        READ_ONLY_WORKER_TOOLS,
        WRITE_TOOL_NAMES,
    )

    tools: dict[str, dict[str, Any]] = {}
    for decl in _TOOL_DECLARATIONS:
        fn = decl["function"]
        name = fn["name"]
        tools[name] = {
            "name": name,
            "description": fn.get("description", ""),
            "parameters": fn.get("parameters", {"type": "object", "properties": {}}),
            "requires_approval": name in APPROVAL_GATED_TOOLS,
            "is_write": name in WRITE_TOOL_NAMES,
            "swarm_read_only": name in READ_ONLY_WORKER_TOOLS,
        }

    agents: list[dict[str, Any]] = []
    for spec in AGENT_SPECS:
        agents.append(
            {
                "id": spec.id,
                "name": spec.name,
                "role": spec.role,
                "region_id": spec.region_id,
                "orbit_id": spec.orbit_id,
                "description": spec.description,
                "tools": list(AGENT_TOOL_NAMES.get(spec.id, ())),
                "swarm_allowed": spec.id in ALLOWED_AGENT_IDS,
            }
        )

    # Backend-controlled workflow intents/actions that are NOT direct LLM function calls
    control_actions = [
        "check_task_status",
        "cancel_task",
        "retry_task",
        "revise_job_search",
        "memory_recall",
        "cloud_fallback",
        "clarify_missing_info",
    ]

    return {
        "schema_version": "1.0.0",
        "source_files": [
            "backend/app/services/neural/routing.py",
            "backend/app/services/agent_registry.py",
            "backend/app/services/swarm/types.py",
            "backend/app/services/run_state.py",
        ],
        "agents": agents,
        "agent_ids": [a["id"] for a in agents],
        "tools": tools,
        "tool_names": sorted(tools.keys()),
        "approval_gated_tools": sorted(APPROVAL_GATED_TOOLS),
        "write_tools": sorted(WRITE_TOOL_NAMES),
        "read_only_tools": sorted(set(tools.keys()) - WRITE_TOOL_NAMES),
        "control_actions": control_actions,
        "run_states": dict(_CANONICAL),
        "swarm": {
            "min_steps": MIN_STEPS,
            "max_steps": MAX_STEPS,
            "allowed_agent_ids": sorted(ALLOWED_AGENT_IDS),
            "plan_json_schema": PLAN_JSON_SCHEMA,
        },
        "languages": ["en", "hi", "hinglish", "gu", "gu_roman", "mixed"],
        "decisions": ["answer", "clarify", "delegate", "approval", "cloud"],
        "intents": [
            "conversation",
            "action_request",
            "recall",
            "research",
            "job_discovery",
            "tutoring",
            "advice",
            "memory_input",
            "task_control",
        ],
        "prohibitions": ["no_write", "no_apply", "no_send_email", "ack_only"],
    }


def main() -> None:
    manifest = extract_manifest()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(
        f"Wrote {OUTPUT_PATH} — {len(manifest['agents'])} agents, "
        f"{len(manifest['tools'])} tools, {len(manifest['approval_gated_tools'])} approval-gated."
    )


if __name__ == "__main__":
    main()
