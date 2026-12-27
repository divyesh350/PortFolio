"""Verify extracted tool manifest matches live backend declarations."""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "backend"))

from app.services.agent_registry import AGENT_SPECS
from app.services.neural.routing import _TOOL_DECLARATIONS


def test_manifest_matches_backend_tools_and_agents() -> None:
    manifest_path = REPO_ROOT / "ml" / "configs" / "tool_schemas.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    backend_tools = {t["function"]["name"] for t in _TOOL_DECLARATIONS}
    backend_agents = {a.id for a in AGENT_SPECS}

    assert set(manifest["tool_names"]) == backend_tools
    assert set(manifest["agent_ids"]) == backend_agents
    assert set(manifest["approval_gated_tools"]) == {
        "propose_crud",
        "workspace_propose",
        "gmail_propose_send",
        "browser_open_or_apply",
    }
    assert len(manifest["tool_names"]) == 13
    assert len(manifest["agent_ids"]) == 9
