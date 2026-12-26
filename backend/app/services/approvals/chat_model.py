"""Structured-output LangChain model factory backed by llm_router selection."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.llm_router import select_candidate_models

DEFAULT_STRUCTURED_TIMEOUT_S = 8.0
SUPPORTED_STRUCTURED_PROVIDERS = frozenset({"gemini"})


@dataclass(frozen=True, slots=True)
class StructuredModelSelection:
    """Selected LangChain chat model and non-sensitive provenance metadata."""

    model: Any | None
    provider: str | None = None
    model_id: str | None = None
    reason_code: str = "ok"


async def build_structured_chat_model(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    agent_id: str = "life_os",
    task_type: str = "classify",
    timeout_s: float = DEFAULT_STRUCTURED_TIMEOUT_S,
    isolated_keys: dict[str, str] | None = None,
) -> StructuredModelSelection:
    """Return a real tool/schema-capable LangChain model selected via `llm_router`.

    Keeps provider policy, free-first rotation, cooldowns, and per-account keys
    inside `llm_router.select_candidate_models`. Does not fabricate `bind_tools`
    for unsupported providers.
    """
    candidates, keys = await select_candidate_models(
        db,
        redis_client,
        agent_id=agent_id,
        require_tools=True,
        prefer_fast_non_reasoning=True,
        task_type=task_type,
        isolated_keys=isolated_keys,
    )
    if not candidates or not keys:
        return StructuredModelSelection(model=None, reason_code="no_eligible_provider")

    chosen = next(
        (
            spec
            for spec in candidates
            if spec.provider in SUPPORTED_STRUCTURED_PROVIDERS and keys.get(spec.provider)
        ),
        None,
    )
    if chosen is None:
        return StructuredModelSelection(
            model=None,
            provider=candidates[0].provider,
            model_id=candidates[0].model_id,
            reason_code="unsupported_structured_provider",
        )

    api_key = keys[chosen.provider]
    if chosen.provider == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI

        model = ChatGoogleGenerativeAI(
            model=chosen.model_id,
            google_api_key=api_key,
            temperature=0,
            timeout=timeout_s,
            max_retries=0,
        )
        return StructuredModelSelection(
            model=model,
            provider=chosen.provider,
            model_id=chosen.model_id,
            reason_code="ok",
        )

    return StructuredModelSelection(
        model=None,
        provider=chosen.provider,
        model_id=chosen.model_id,
        reason_code="unsupported_structured_provider",
    )
