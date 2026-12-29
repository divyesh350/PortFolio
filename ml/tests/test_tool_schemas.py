"""Verify extracted V2 tool manifest matches the live backend catalog."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "backend"))

from app.services.agent_registry import AGENT_SPECS
from app.services.agent_runtime.catalog.live_handlers import _build_handlers
from app.services.agent_runtime.catalog.registry import BUILTIN_CAPABILITY_SPECS


def test_manifest_matches_backend_catalog_v2() -> None:
    """C1: Manifest is sourced from V2 BUILTIN_CAPABILITY_SPECS, not legacy declarations."""
    manifest_path = REPO_ROOT / "ml" / "configs" / "tool_schemas.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # Schema version bumped to 2.0.0 with a deterministic contract hash.
    assert manifest["schema_version"] == "2.0.0"
    assert re.fullmatch(r"[0-9a-f]{64}", manifest["catalog_contract_hash"])

    # Bound tools are exactly those with real live handlers (trainable/discoverable).
    declared_names = {s.name for s in BUILTIN_CAPABILITY_SPECS}
    bound_names = set(_build_handlers().keys()) & declared_names
    disabled_names = declared_names - bound_names

    assert set(manifest["tool_names"]) == bound_names
    assert set(manifest["all_tool_names"]) == declared_names
    assert set(manifest["disabled_tool_names"]) == disabled_names
    assert set(manifest["bound_tool_names"]) == bound_names
    assert len(manifest["all_tool_names"]) == 41
    assert len(manifest["bound_tool_names"]) == len(bound_names)
    assert len(manifest["disabled_tool_names"]) == len(disabled_names)

    # Unwired tools are excluded from the trainable/discoverable tool list.
    assert not (set(manifest["tool_names"]) & set(manifest["disabled_tool_names"]))

    # Approval-gated tool set is unchanged.
    assert set(manifest["approval_gated_tools"]) == {
        "propose_crud",
        "workspace_propose",
        "gmail_propose_send",
        "browser_open_or_apply",
    }

    # Agent IDs still come from the live agent registry.
    assert set(manifest["agent_ids"]) == {a.id for a in AGENT_SPECS}

    # Every bound tool carries required metadata fields.
    for name, spec in manifest["tools"].items():
        assert name in bound_names
        for key in (
            "name",
            "description",
            "parameters",
            "requires_approval",
            "is_write",
            "risk",
            "capability",
            "bound",
        ):
            assert key in spec, f"tool '{name}' missing '{key}'"
        assert spec["bound"] is True


def test_disabled_tools_excluded_from_trainable_list() -> None:
    """C1: Unwired/catalog-only specs must not appear in trainable tool_names."""
    manifest_path = REPO_ROOT / "ml" / "configs" / "tool_schemas.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert not set(manifest["tool_names"]) & set(manifest["disabled_tool_names"])
    # Known historically-unbound capabilities are disabled.
    for disabled in (
        "verify_business_lead",
        "career_profile_read",
        "career_jobs_discover",
        "career_jobs_score",
        "browser_submit_proposal",
        "code_repo_read",
        "media_control",
        "discover_tools",
    ):
        assert disabled in manifest["disabled_tool_names"]
        assert disabled not in manifest["tool_names"]
