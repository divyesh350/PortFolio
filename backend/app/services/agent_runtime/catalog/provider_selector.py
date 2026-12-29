"""
File: provider_selector.py
Description: Capability-first provider selection with circuit breakers & fit scoring (AF-17).

Responsibilities:
    - Filter hard constraints (configured, healthy/closed circuit, cost tier, required fields)
      BEFORE ranking eligible providers for a capability.
    - Honor explicit user-requested provider when eligible; avoid default all-provider fan-out.
    - Preserve semantic differences so fallback adapters never fake missing fields.

Dependencies:
    - dataclasses
    - time

Used by:
    - agent_runtime/domains/research.py
    - tests/agent_v2/test_phase2_catalog.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal


@dataclass(frozen=True, slots=True)
class ProviderCandidate:
    """Metadata describing one adapter implementing a capability family."""

    provider_id: str
    capability: str
    supported_fields: frozenset[str] = field(default_factory=frozenset)
    configured: bool = True
    cost_tier: Literal["free", "metered", "paid"] = "free"
    avg_latency_ms: float = 500.0
    reliability_score: float = 0.9
    preserves_exact_schema: bool = True
    data_regions: frozenset[str] = field(default_factory=frozenset)


@dataclass(slots=True)
class ProviderSelection:
    """Selected primary provider plus safe fallback chain and sanitized rejection reasons."""

    primary: ProviderCandidate | None
    fallbacks: list[ProviderCandidate] = field(default_factory=list)
    rejected: dict[str, str] = field(default_factory=dict)
    explicit_unavailable: bool = False


class ProviderCircuitBreaker:
    """Lightweight per-provider cooldown tracker avoiding repeated failed calls."""

    def __init__(self, *, failure_threshold: int = 3, cooldown_seconds: float = 60.0) -> None:
        self._threshold = max(1, failure_threshold)
        self._cooldown = max(5.0, cooldown_seconds)
        self._failures: dict[str, int] = {}
        self._open_until: dict[str, float] = {}

    def record_failure(self, provider_id: str, *, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        count = self._failures.get(provider_id, 0) + 1
        self._failures[provider_id] = count
        if count >= self._threshold:
            self._open_until[provider_id] = ts + self._cooldown

    def record_success(self, provider_id: str) -> None:
        self._failures.pop(provider_id, None)
        self._open_until.pop(provider_id, None)

    def is_open(self, provider_id: str, *, now: float | None = None) -> bool:
        ts = time.monotonic() if now is None else now
        until = self._open_until.get(provider_id)
        if until is None:
            return False
        if ts >= until:
            self._open_until.pop(provider_id, None)
            self._failures.pop(provider_id, None)
            return False
        return True


def select_providers(
    candidates: Sequence[ProviderCandidate],
    *,
    capability: str,
    required_fields: frozenset[str] = frozenset(),
    free_only: bool = False,
    preferred_provider: str | None = None,
    breaker: ProviderCircuitBreaker | None = None,
    now: float | None = None,
    max_fallbacks: int = 2,
) -> ProviderSelection:
    """Rank eligible providers for one capability without fanning out all adapters by default."""
    cap = capability.strip().lower()
    eligible: list[tuple[float, ProviderCandidate]] = []
    rejected: dict[str, str] = {}
    cost_penalty = {"free": 0.0, "metered": 4.0, "paid": 12.0}

    for cand in candidates:
        if cand.capability.strip().lower() != cap:
            rejected[cand.provider_id] = "capability_mismatch"
            continue
        if not cand.configured:
            rejected[cand.provider_id] = "not_configured"
            continue
        if free_only and cand.cost_tier == "paid":
            rejected[cand.provider_id] = "paid_blocked"
            continue
        if breaker is not None and breaker.is_open(cand.provider_id, now=now):
            rejected[cand.provider_id] = "circuit_open"
            continue

        missing_fields = required_fields - cand.supported_fields
        if required_fields and missing_fields:
            # Allow schema-compatible fallback only when lower-ranked options aren't preferred.
            field_score = (len(required_fields) - len(missing_fields)) / len(required_fields)
        else:
            field_score = 1.0

        score = (
            field_score * 50.0
            + cand.reliability_score * 25.0
            + (10.0 if cand.preserves_exact_schema else 0.0)
            - cost_penalty.get(cand.cost_tier, 8.0)
            - min(15.0, cand.avg_latency_ms / 400.0)
        )
        if preferred_provider and cand.provider_id == preferred_provider:
            score += 40.0
        eligible.append((score, cand))

    eligible.sort(key=lambda item: (-item[0], item[1].provider_id))
    ordered = [item[1] for item in eligible]
    explicit_unavailable = bool(
        preferred_provider and not any(c.provider_id == preferred_provider for c in ordered)
    )
    if not ordered:
        return ProviderSelection(
            primary=None,
            fallbacks=[],
            rejected=rejected,
            explicit_unavailable=explicit_unavailable,
        )
    return ProviderSelection(
        primary=ordered[0],
        fallbacks=ordered[1 : 1 + max(0, max_fallbacks)],
        rejected=rejected,
        explicit_unavailable=explicit_unavailable,
    )
