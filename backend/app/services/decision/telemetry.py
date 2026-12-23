"""Persist prompt-free decision telemetry and expose provider health."""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import AccountScope
from app.db.models.workflow import JarvisDecisionEvent
from app.services.decision.deterministic import DeterministicDecisionProvider
from app.services.decision.gemini import GeminiDecisionProvider
from app.services.decision.groq_structured import GroqStructuredDecisionProvider
from app.services.decision.nvidia import NvidiaDecisionProvider
from app.services.decision.openrouter import OpenRouterDecisionProvider
from app.services.decision.types import DecisionResult, TurnRoutingRecommendation
from app.services.secrets import resolve_many_secrets


async def record_decision_event(
    db: AsyncSession,
    *,
    scope: AccountScope,
    run_id: str | None,
    purpose: str,
    result: DecisionResult,
    recommendation: TurnRoutingRecommendation | None = None,
) -> None:
    """Store decision outcome without raw user prompt text."""
    selected_agent = None
    confidence = None
    shadow_disagreement = False
    if recommendation is not None:
        selected_agent = (
            recommendation.selected_agents[0] if recommendation.selected_agents else "conversation"
        )
        confidence = recommendation.confidence
        shadow_disagreement = recommendation.shadow_disagreement
    row = JarvisDecisionEvent(
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        runId=run_id,
        purpose=purpose,
        provider=result.provider,
        model=result.model,
        latencyMs=result.latency_ms,
        confidence=confidence,
        selectedAgent=selected_agent,
        fallbackReason=result.fallback_reason,
        cacheHit=result.cache_hit,
        shadowDisagreement=shadow_disagreement,
        inputTokens=result.input_tokens,
        outputTokens=result.output_tokens,
        status="ok",
    )
    db.add(row)
    await db.flush()


async def decision_provider_health(db: AsyncSession) -> dict[str, Any]:
    keys = await resolve_many_secrets(db, ["gemini", "nvidia", "openrouter", "groq"])
    out: dict[str, Any] = {}
    if keys.get("gemini") and get_settings().allows_private("gemini"):
        out["gemini"] = await GeminiDecisionProvider(keys["gemini"]).health_check()
    else:
        out["gemini"] = False
    if keys.get("nvidia"):
        out["nvidia"] = await NvidiaDecisionProvider(keys["nvidia"]).health_check()
    else:
        out["nvidia"] = False
    if keys.get("openrouter"):
        out["openrouter"] = await OpenRouterDecisionProvider(keys["openrouter"]).health_check()
    else:
        out["openrouter"] = False
    if keys.get("groq"):
        out["groq"] = await GroqStructuredDecisionProvider(keys["groq"]).health_check()
    else:
        out["groq"] = False
    out["deterministic"] = await DeterministicDecisionProvider().health_check()
    return out
