"""
File: extract_tool_schemas.py
Description: Extracts canonical agent definitions, callable tool JSON schemas,
             write/approval rules, swarm constraints, and run states directly from
             the JARVIS backend codebase into `ml/configs/tool_schemas.json`.

Responsibilities:
    - Import real backend registries without opening DB/Redis connections.
    - Switch extraction source from the legacy 13-tool `neural.routing._TOOL_DECLARATIONS`
      to the live canonical V2 `BUILTIN_CAPABILITY_SPECS` plus bound/policy metadata
      from `catalog.live_handlers`.
    - Annotate each tool with read/write/approval metadata.
    - Emit `schema_version: "2.0.0"`, a deterministic `catalog_contract_hash`
      (SHA-256 of sorted canonical specs), `bound_tool_names` (real handlers),
      and `disabled_tool_names` (declared but unwired). Unwired tools are excluded
      from the trainable/discoverable lists.
    - Persist deterministic JSON schema manifest used by dataset validators and evals.

Dependencies:
    - backend/app/services/agent_runtime.catalog.registry (BUILTIN_CAPABILITY_SPECS)
    - backend/app/services/agent_runtime.catalog.live_handlers (bound handlers)

Used by:
    - ml/teacher/schema.py
    - ml/teacher/validators.py
    - ml/tests/test_tool_schemas.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import hashlib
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


def _load_backend_modules() -> None:
    """Ensure the backend tree is importable without opening DB/Redis connections."""
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))


def extract_manifest() -> dict[str, Any]:
    """Read authoritative tool/agent contracts from the live backend V2 catalog.

    Extraction source is now the canonical `BUILTIN_CAPABILITY_SPECS` (41
    declarations) plus the bound handler set from `catalog.live_handlers`, rather
    than the legacy 13-tool `neural.routing._TOOL_DECLARATIONS`.
    """
    _load_backend_modules()

    from app.services.agent_runtime.catalog.live_handlers import _build_handlers
    from app.services.agent_runtime.catalog.registry import (
        BUILTIN_CAPABILITY_SPECS,
    )
    from app.services.run_state import _CANONICAL
    from app.services.swarm.types import (
        ALLOWED_AGENT_IDS,
        MAX_STEPS,
        MIN_STEPS,
        PLAN_JSON_SCHEMA,
        READ_ONLY_WORKER_TOOLS,
        WRITE_TOOL_NAMES,
    )

    bound_handlers = _build_handlers()
    bound_names = set(bound_handlers.keys())

    tools: dict[str, dict[str, Any]] = {}
    disabled_tool_names: list[str] = []
    for spec in BUILTIN_CAPABILITY_SPECS:
        name = spec.name
        entry = {
            "name": name,
            "description": spec.description,
            "parameters": spec.args_model.model_json_schema(),
            "requires_approval": name in APPROVAL_GATED_TOOLS,
            "is_write": name in WRITE_TOOL_NAMES,
            "swarm_read_only": name in READ_ONLY_WORKER_TOOLS,
            "risk": spec.risk,
            "capability": spec.capability,
            "cost_tier": spec.cost_tier,
            "data_scope": spec.data_scope,
            "bound": name in bound_names,
        }
        if name in bound_names:
            tools[name] = entry
        else:
            disabled_tool_names.append(name)

    # Deterministic catalog contract hash: SHA-256 over sorted canonical specs.
    spec_payload = []
    for spec in sorted(BUILTIN_CAPABILITY_SPECS, key=lambda s: s.name):
        spec_payload.append(
            {
                "name": spec.name,
                "capability": spec.capability,
                "risk": spec.risk,
                "schema": spec.args_model.model_json_schema(),
            }
        )
    catalog_contract_hash = hashlib.sha256(
        json.dumps(spec_payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()

    agents: list[dict[str, Any]] = []
    try:
        from app.services.agent_registry import AGENT_SPECS, AGENT_TOOL_NAMES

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
    except Exception:  # pragma: no cover - agent_registry may vary by deployment  # noqa: BLE001
        agents = []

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
        "schema_version": "2.0.0",
        "catalog_contract_hash": catalog_contract_hash,
        "source_files": [
            "backend/app/services/agent_runtime/catalog/registry.py",
            "backend/app/services/agent_runtime/catalog/live_handlers.py",
            "backend/app/services/agent_runtime/catalog/discovery.py",
            "backend/app/services/agent_runtime/swarm/types.py",
        ],
        "agents": agents,
        "agent_ids": [a["id"] for a in agents],
        "tools": tools,
        "tool_names": sorted(tools.keys()),
        "all_tool_names": sorted(s.name for s in BUILTIN_CAPABILITY_SPECS),
        "bound_tool_names": sorted(
            bound_names & {s.name for s in BUILTIN_CAPABILITY_SPECS}
        ),
        "disabled_tool_names": sorted(disabled_tool_names),
        "approval_gated_tools": sorted(APPROVAL_GATED_TOOLS),
        "write_tools": sorted(WRITE_TOOL_NAMES),
        "read_only_tools": sorted(
            {s.name for s in BUILTIN_CAPABILITY_SPECS} - WRITE_TOOL_NAMES
        ),
        "control_actions": control_actions,
        "unwired_tool_names": sorted(disabled_tool_names),
        # Legacy-compatible metadata keys consumed by dataset validators.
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
        "decisions": ["answer", "clarify", "delegate", "approval", "cloud"],
        "languages": ["en", "hi", "hinglish", "gu", "gu_roman", "mixed"],
        "prohibitions": ["no_write", "no_apply", "no_send_email", "ack_only"],
        "run_states": dict(_CANONICAL) if "_CANONICAL" in dir() else {},
        "swarm": {
            "min_steps": MIN_STEPS,
            "max_steps": MAX_STEPS,
            "allowed_agent_ids": sorted(ALLOWED_AGENT_IDS),
            "plan_json_schema": PLAN_JSON_SCHEMA,
        },
    }


def main() -> None:
    manifest = extract_manifest()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(
        f"Wrote {OUTPUT_PATH} — schema_version {manifest['schema_version']}, "
        f"{len(manifest['agents'])} agents, {len(manifest['tools'])} bound tools, "
        f"{len(manifest['disabled_tool_names'])} disabled/unwired, "
        f"catalog_contract_hash={manifest['catalog_contract_hash'][:16]}..."
    )


if __name__ == "__main__":
    main()
