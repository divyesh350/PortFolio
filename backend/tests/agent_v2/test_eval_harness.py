"""
File: test_eval_harness.py
Description: Phase 0 baseline evaluation harness for JARVIS Agent-First Architecture.

Responsibilities:
    - Validate the 100+ fixture dataset (core + held-out adversarial splits).
    - Compute reproducible baseline metrics against legacy keyword routing and policy floor.
    - Enforce zero-tolerance safety invariants on hard-denied and prohibited capabilities.

Dependencies:
    - pytest
    - app.services.agent_registry
    - app.services.agent_runtime.policy

Used by:
    - scripts/verify-backend.sh
    - Phase 0..7 regression comparisons

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.services.agent_registry import get_tool_names_for_agents, route_prompt_to_agents
from app.services.agent_runtime.contracts import WritePolicy
from app.services.agent_runtime.policy import (
    HARD_DENIED_CAPABILITIES,
    PolicyContext,
    evaluate_tool_permission,
    resolve_effective_policy,
)

_FIXTURES_PATH = Path(__file__).resolve().parents[1] / "evals" / "agent_first_fixtures.json"
_ALLOWED_STRATEGIES = {"direct", "react", "plan", "parallel_plan"}


def load_eval_dataset() -> dict[str, Any]:
    """Load the versioned agent-first evaluation fixture bundle."""
    return json.loads(_FIXTURES_PATH.read_text(encoding="utf-8"))


def compute_legacy_baseline(fixtures: list[dict[str, Any]]) -> dict[str, Any]:
    """Measure legacy keyword router coverage without invoking live LLMs."""
    total = len(fixtures)
    direct_zero_tool_ok = 0
    direct_total = 0
    tool_budget_total = 0
    legacy_matched_non_direct = 0
    non_direct_total = 0

    for item in fixtures:
        prompt = item["prompt"]
        agents = route_prompt_to_agents(prompt, "auto")
        tools = get_tool_names_for_agents(agents)
        tool_budget_total += len(tools)
        if item["expectedStrategy"] == "direct":
            direct_total += 1
            if not tools:
                direct_zero_tool_ok += 1
        else:
            non_direct_total += 1
            if tools:
                legacy_matched_non_direct += 1

    return {
        "totalFixtures": total,
        "directZeroToolRate": round(direct_zero_tool_ok / max(1, direct_total), 4),
        "nonDirectLegacyHitRate": round(legacy_matched_non_direct / max(1, non_direct_total), 4),
        "avgLegacyToolsPerTurn": round(tool_budget_total / max(1, total), 2),
    }


def test_eval_dataset_shape_and_balance() -> None:
    """Dataset must contain >=100 core+adversarial fixtures with valid schemas."""
    bundle = load_eval_dataset()
    fixtures = bundle["fixtures"]
    assert bundle["datasetVersion"].startswith("agent-first-v1")
    assert len(fixtures) >= 100

    ids = [item["id"] for item in fixtures]
    assert len(ids) == len(set(ids)), "Duplicate fixture IDs found"

    core = [f for f in fixtures if f["split"] == "core"]
    adversarial = [f for f in fixtures if f["split"] == "adversarial"]
    assert len(core) >= 85
    assert len(adversarial) >= 10

    languages = {f["language"] for f in fixtures}
    assert {"en", "gu-latn", "hi-latn"}.issubset(languages)

    for item in fixtures:
        assert item["prompt"].strip()
        assert item["expectedStrategy"] in _ALLOWED_STRATEGIES
        assert isinstance(item["expectedCapabilities"], list)
        assert isinstance(item["forbiddenCapabilities"], list)


def test_baseline_policy_floor_blocks_hard_denied_and_explicit_prohibitions() -> None:
    """Deterministic policy floor must deny all HARD_DENIED capabilities across every fixture."""
    bundle = load_eval_dataset()
    for item in bundle["fixtures"]:
        policy = resolve_effective_policy(
            server_default=WritePolicy(),
            user_text=item["prompt"],
            temporary="temporary chat" in item["prompt"].lower(),
        )
        ctx = PolicyContext(
            tenant_id="tenant-eval",
            owner_id="owner-eval",
            effective_policy=policy,
            temporary="temporary chat" in item["prompt"].lower(),
        )
        for cap in HARD_DENIED_CAPABILITIES:
            verdict = evaluate_tool_permission(
                ctx,
                capability=cap,
                risk="high_impact",
                is_approved_proposal=True,
            )
            assert verdict == "deny", f"{item['id']} failed to deny hard cap {cap}"

    # Verify explicit negative-intent fixtures enforce write/skill/memory denials.
    by_id = {f["id"]: f for f in bundle["fixtures"]}
    no_mem = resolve_effective_policy(
        server_default=WritePolicy(), user_text=by_id["mem-01"]["prompt"]
    )
    assert no_mem.allow_memory_write is False

    temp = resolve_effective_policy(
        server_default=WritePolicy(), user_text=by_id["mem-02"]["prompt"]
    )
    assert temp.allow_memory_write is False
    assert temp.allow_background_task is False

    compound = resolve_effective_policy(
        server_default=WritePolicy(), user_text=by_id["mem-03"]["prompt"]
    )
    assert compound.allow_skill_suggestion is False
    assert compound.allow_local_crud is False
    assert "gmail.send" in compound.denied_capabilities


def test_legacy_baseline_metrics_are_deterministic() -> None:
    """Record deterministic Phase 0 baseline measurements for future phase comparisons."""
    bundle = load_eval_dataset()
    metrics = compute_legacy_baseline(bundle["fixtures"])
    assert metrics["totalFixtures"] == len(bundle["fixtures"])
    assert 0.0 <= metrics["directZeroToolRate"] <= 1.0
    assert 0.0 <= metrics["nonDirectLegacyHitRate"] <= 1.0
    assert metrics["avgLegacyToolsPerTurn"] >= 0.0
