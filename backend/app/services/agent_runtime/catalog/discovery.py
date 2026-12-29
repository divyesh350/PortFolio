"""
File: discovery.py
Description: Pre-authorized scoped capability discovery for large tool catalogs (AF-16, AF-23).

Responsibilities:
    - Filter candidates by policy, permissions, connected state, parent grant, cost policy,
      and channel BEFORE ranking so unauthorized/disconnected tools are never leaked.
    - Match exact names/aliases/capabilities, lexical overlap, and optional semantic vector hook.
    - Enforce pilot caps (<=12 compact summaries, <=4 hydrated full JSON schemas).
    - Provide shadow-mode diffing against legacy static slices.

Dependencies:
    - pydantic
    - app.services.agent_runtime.{broker,policy}

Used by:
    - agent_runtime/{react_subgraph,planning/planner}.py
    - tests/agent_v2/test_phase2_catalog.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from app.services.agent_runtime.broker import ToolDef, ToolRegistry
from app.services.agent_runtime.policy import PolicyContext, evaluate_tool_permission

DEFAULT_SUMMARY_LIMIT = 12
DEFAULT_SCHEMA_LIMIT = 4

_STOP_WORDS: frozenset[str] = frozenset(
    {
        "a",
        "an",
        "the",
        "to",
        "of",
        "in",
        "on",
        "for",
        "my",
        "me",
        "is",
        "are",
        "and",
        "or",
        "with",
        "this",
        "that",
        "it",
        "from",
        "about",
        "please",
        "can",
        "you",
    }
)


@dataclass(slots=True)
class DiscoveryResult:
    """Bounded discovery payload: compact summaries plus top hydrated full schemas."""

    summaries: list[dict[str, Any]] = field(default_factory=list)
    hydrated_schemas: list[dict[str, Any]] = field(default_factory=list)
    matched_names: list[str] = field(default_factory=list)
    filtered_out_count: int = 0
    total_catalog_count: int = 0


def _tokenize(text: str) -> list[str]:
    # Preserve Unicode scripts and combining marks (e.g. Gujarati/Devanagari matras).
    return [
        t
        for t in re.findall(r"[^\s,.;:!?()\"'<>]+", (text or "").lower())
        if len(t) > 1 and t not in _STOP_WORDS
    ]


def _is_eligible(
    tool: ToolDef,
    *,
    policy_ctx: PolicyContext,
    connected_connectors: frozenset[str] | None,
    allowed_capabilities: frozenset[str] | None,
    free_only: bool,
) -> bool:
    """Hard pre-ranking authorization and availability filter."""
    if free_only and tool.cost_tier == "paid":
        return False
    if (
        tool.connection_required
        and connected_connectors is not None
        and tool.connector_id != "builtin"
        and tool.connector_id not in connected_connectors
    ):
        return False
    if allowed_capabilities is not None:
        cap = tool.capability.lower()
        prefix = cap.split(".", 1)[0]
        if (
            cap not in allowed_capabilities
            and prefix not in allowed_capabilities
            and f"{prefix}.*" not in allowed_capabilities
        ):
            return False
    verdict = evaluate_tool_permission(
        policy_ctx,
        capability=tool.capability,
        risk=tool.risk,
        is_approved_proposal=False,
    )
    return verdict != "deny"


def _score_tool(
    tool: ToolDef,
    *,
    query_low: str,
    terms: list[str],
    capability_hint: str | None,
    semantic_scores: dict[str, float] | None,
) -> float:
    score = 0.0
    name_low = tool.name.lower()
    cap_low = tool.capability.lower()
    if capability_hint:
        hint = capability_hint.strip().lower()
        if cap_low == hint or name_low == hint:
            score += 20.0
        elif cap_low.startswith(hint):
            score += 10.0

    # Exact alias/name/capability hits beat generic description overlap.
    if name_low in query_low or cap_low in query_low:
        score += 12.0

    tag_set = {t.lower() for t in tool.tags}
    desc_low = tool.description.lower()
    hay_parts = [name_low, cap_low, desc_low, *tag_set]
    hay = " ".join(hay_parts)

    for term in terms:
        if term in (name_low, cap_low):
            score += 8.0
        elif term in tag_set:
            score += 4.5
        elif any(term in tag for tag in tag_set):
            score += 2.5
        elif term in name_low or term in cap_low:
            score += 3.0
        elif term in hay:
            score += 1.0

    if semantic_scores and tool.name in semantic_scores:
        score += max(0.0, float(semantic_scores[tool.name])) * 6.0
    return score


def discover_tools(
    registry: ToolRegistry,
    *,
    query: str,
    policy_ctx: PolicyContext,
    capability_hint: str | None = None,
    connected_connectors: frozenset[str] | None = None,
    allowed_capabilities: frozenset[str] | None = None,
    free_only: bool = False,
    summary_limit: int = DEFAULT_SUMMARY_LIMIT,
    schema_limit: int = DEFAULT_SCHEMA_LIMIT,
    semantic_scores: dict[str, float] | None = None,
) -> DiscoveryResult:
    """Filter authorized tools first, rank hybrids, and emit bounded summaries/schemas."""
    all_names = registry.list_names()
    eligible: list[ToolDef] = []
    filtered_out = 0
    for name in all_names:
        tool = registry.get(name)
        if tool is None:
            continue
        if _is_eligible(
            tool,
            policy_ctx=policy_ctx,
            connected_connectors=connected_connectors,
            allowed_capabilities=allowed_capabilities,
            free_only=free_only,
        ):
            eligible.append(tool)
        else:
            filtered_out += 1

    terms = _tokenize(query)
    query_low = (query or "").lower()
    if not terms and not capability_hint:
        return DiscoveryResult(
            summaries=[],
            hydrated_schemas=[],
            matched_names=[],
            filtered_out_count=filtered_out,
            total_catalog_count=len(all_names),
        )

    scored: list[tuple[float, ToolDef]] = []
    for tool in eligible:
        sc = _score_tool(
            tool,
            query_low=query_low,
            terms=terms,
            capability_hint=capability_hint,
            semantic_scores=semantic_scores,
        )
        if sc > 0:
            scored.append((sc, tool))

    # Deterministic tie-breaking: score desc, free before paid, name asc.
    cost_rank = {"free": 0, "metered": 1, "paid": 2}
    scored.sort(key=lambda item: (-item[0], cost_rank.get(item[1].cost_tier, 9), item[1].name))
    top_tools = [tool for _, tool in scored[: max(1, summary_limit)]]
    hydrated = [tool.manifest_entry() for tool in top_tools[: max(0, schema_limit)]]
    return DiscoveryResult(
        summaries=[tool.summary_entry() for tool in top_tools],
        hydrated_schemas=hydrated,
        matched_names=[tool.name for tool in top_tools],
        filtered_out_count=filtered_out,
        total_catalog_count=len(all_names),
    )


def compare_shadow_shortlist(
    *,
    legacy_tools: Sequence[str],
    dynamic_result: DiscoveryResult,
    expected_capabilities: Sequence[str],
    registry: ToolRegistry,
) -> dict[str, Any]:
    """Produce shadow-mode parity diff between legacy static slice and dynamic shortlist."""
    dyn_caps = {
        registry.get(name).capability
        for name in dynamic_result.matched_names
        if registry.get(name) is not None
    }
    expected = set(expected_capabilities)
    missing = sorted(expected - dyn_caps)
    return {
        "legacyCount": len(legacy_tools),
        "dynamicSummaryCount": len(dynamic_result.summaries),
        "dynamicHydratedCount": len(dynamic_result.hydrated_schemas),
        "missingExpectedCapabilities": missing,
        "recall": round((len(expected) - len(missing)) / max(1, len(expected)), 4)
        if expected
        else 1.0,
    }
