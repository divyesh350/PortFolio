"""Decision provider protocol — separate from conversational LLM routing."""

from __future__ import annotations

from typing import Protocol

from app.services.decision.types import DecisionQuestion, DecisionResult


class DecisionProvider(Protocol):
    """Adapter for one decision backend (NVIDIA, OpenRouter, Groq, deterministic)."""

    provider_id: str

    async def decide(
        self,
        *,
        state: str,
        questions: tuple[DecisionQuestion, ...],
        model_id: str,
        timeout_sec: float,
    ) -> DecisionResult:
        """Evaluate all questions against state in one request when supported."""

    async def health_check(self) -> bool:
        """Lightweight reachability probe for settings UI."""
