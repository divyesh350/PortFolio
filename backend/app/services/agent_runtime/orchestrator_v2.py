"""
File: orchestrator_v2.py
Description: Lead-first V2 turn entry preparation running BEFORE legacy keyword routing (AF-02).

Responsibilities:
    - Produce `InterpretationRecord` (lead-integrated by default; optional fast repair only
      for degraded STT / high ambiguity) while preserving immutable `original_text`.
    - Run pre-authorized canonical capability discovery (`discover_tools`) before any legacy
      `route_prompt_to_agents` / `classify_regions` dispatch.
    - Keep `orchestrator.py` changes minimal and instantly reversible via feature flags.

Dependencies:
    - app.services.agent_runtime.{catalog,interpretation,policy}

Used by:
    - orchestrator.py (when `agent_v2_enabled()` and `dynamic_catalog_mode() == 'on'`)
    - tests/agent_v2/test_phase3_react_and_life_os.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from app.services.agent_runtime.broker import ToolRegistry
from app.services.agent_runtime.catalog.discovery import DiscoveryResult, discover_tools
from app.services.agent_runtime.contracts import WritePolicy
from app.services.agent_runtime.interpretation import (
    InterpretationRecord,
    maybe_repair_degraded_input,
)
from app.services.agent_runtime.policy import PolicyContext, resolve_effective_policy


@dataclass(slots=True)
class PreparedLeadTurn:
    """Typed entry envelope produced by the AI-first lead preamble."""

    interpretation: InterpretationRecord
    policy_ctx: PolicyContext
    discovery: DiscoveryResult
    selected_strategy: Literal["direct", "react", "plan", "parallel_plan"] = "direct"
    warnings: list[str] = field(default_factory=list)


async def prepare_lead_turn(
    *,
    tenant_id: str,
    owner_id: str,
    raw_text: str,
    registry: ToolRegistry,
    channel: Literal["chat", "voice", "today"] = "chat",
    temporary: bool = False,
    free_only: bool = True,
    connected_connectors: frozenset[str] | None = None,
    stt_confidence: float | None = None,
    timezone_name: str = "Asia/Kolkata",
    language: str = "auto",
    repair_generate: Any | None = None,
) -> PreparedLeadTurn:
    """Build deterministic policy floor, interpretation, and scoped tool shortlist."""
    policy = resolve_effective_policy(
        server_default=WritePolicy(),
        user_text=raw_text,
        temporary=temporary,
    )
    policy_ctx = PolicyContext(
        tenant_id=tenant_id,
        owner_id=owner_id,
        effective_policy=policy,
        temporary=temporary,
    )
    interp = await maybe_repair_degraded_input(
        raw_text,
        channel=channel,
        stt_confidence=stt_confidence,
        timezone_name=timezone_name,
        language=language,
        generate=repair_generate,
    )
    disc = discover_tools(
        registry,
        query=interp.normalized_intent,
        policy_ctx=policy_ctx,
        connected_connectors=connected_connectors,
        free_only=free_only,
    )
    strategy: Literal["direct", "react", "plan", "parallel_plan"] = (
        "direct" if not disc.matched_names else "react"
    )
    return PreparedLeadTurn(
        interpretation=interp,
        policy_ctx=policy_ctx,
        discovery=disc,
        selected_strategy=strategy,
    )
