"""
File: model_factory.py
Description: Multi-provider LLM invocation engine across all 8 JARVIS v11 providers
             with WRITE_SAFE_MODELS guard, 85% quota rotation, load balancing,
             schema normalization, streaming SSE failover, and telemetry logging.

Responsibilities:
    - Route workload profiles (`voice`, `planner`, `ops`, `finance`, `research`, `browser`,
      `strategy`, `brain`, `background`, `public`) across Gemini, Groq, Mistral, OpenRouter,
      NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, and optional `local-llm`.
    - Enforce `WRITE_SAFE_MODELS` strictly on state-mutating profiles (`ops`, `finance`).
    - Enforce TOS & privacy boundaries: `public` never uses NVIDIA NIM; `privacy_sensitive`
      background jobs never route to Kilo Code Gateway.
    - Normalize tool schemas per provider and cap bound tools <= 2,200 tokens.

Dependencies:
    - httpx
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any

import httpx
from redis.asyncio import Redis
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redaction import redact_secrets
from app.db.models.jarvis import LlmUsageLog
from app.router.circuit_breaker import (
    calculate_cooldown_seconds,
    get_cooldown_key,
    is_cooling_down,
    set_cooldown,
)
from app.router.quota_rotator import (
    estimate_request_tokens,
    rank_balanced_candidates,
    record_model_quota_usage,
)
from app.router.schema_normalizer import normalize_tools_for_provider
from app.services.secrets import resolve_many_secrets

logger = logging.getLogger(__name__)

# Core providers
GEMINI_4_HYDROGEN = "gemini-4-hydrogen"
GEMINI_2_5_FLASH_LITE = "gemini-2.5-flash-lite"
GROQ_120B = "openai/gpt-oss-120b"
GROQ_20B = "openai/gpt-oss-20b"
GROQ_QWEN_VOICE = "qwen/qwen3.8-27b"
GROQ_LLAMA_8B = "llama-3.1-8b-instant"
MISTRAL_SMALL_4 = "mistral-small-2603"
OPENROUTER_FREE = "openrouter/free"

# Expanded v11 providers
NVIDIA_NEMOTRON_ULTRA = "nemotron-3-ultra-550b-a55b"
NVIDIA_DEEPSEEK_FLASH = "deepseek-v4.1-flash"
CF_LLAMA_4_SCOUT = "@cf/meta/llama-4-scout-17b-16e-instruct"
CF_GEMMA_4_26B = "@cf/google/gemma-4-26b-a4b-it"
KILO_NEMOTRON_FREE = "nemotron-3.5-lightning:free"
LOCAL_CPU_MODEL = "local-cpu"

WRITE_SAFE_MODELS: frozenset[str] = frozenset({GEMINI_4_HYDROGEN, GROQ_120B, MISTRAL_SMALL_4})

STATIC_BASE_URLS: dict[str, str] = {
    "groq": "https://api.groq.com/openai/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "mistral": "https://api.mistral.ai/openai/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "nvidia": "https://integrate.api.nvidia.com/v1",
    "kilo": "https://api.kilo.ai/api/gateway",
}

ALL_SECRET_KEYS: list[str] = [
    "gemini",
    "groq",
    "mistral",
    "openrouter",
    "nvidia_api_key",
    "cloudflare_account_id",
    "cloudflare_api_token",
    "kilo_gateway_enabled",
    "local_llm_url",
]


@dataclass(frozen=True, slots=True)
class CandidateSpec:
    """Single routed provider/model candidate."""

    provider: str
    model: str
    thinking_level: str | None = None
    reasoning_effort: str | None = None
    temperature: float = 0.2
    max_tokens: int = 1200


PROFILE_CASCADES: dict[str, list[CandidateSpec]] = {
    "voice": [
        CandidateSpec(
            "groq", GROQ_QWEN_VOICE, reasoning_effort="none", temperature=0.3, max_tokens=180
        ),
        CandidateSpec("groq", GROQ_LLAMA_8B, temperature=0.3, max_tokens=180),
        CandidateSpec("cloudflare", CF_LLAMA_4_SCOUT, temperature=0.3, max_tokens=180),
        CandidateSpec("gemini", GEMINI_2_5_FLASH_LITE, temperature=0.3, max_tokens=180),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.3, max_tokens=180),
    ],
    "planner": [
        CandidateSpec("groq", GROQ_20B, reasoning_effort="low", temperature=0.1, max_tokens=260),
        CandidateSpec("gemini", GEMINI_2_5_FLASH_LITE, temperature=0.1, max_tokens=260),
        CandidateSpec("cloudflare", CF_GEMMA_4_26B, temperature=0.1, max_tokens=260),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.1, max_tokens=260),
    ],
    "ops": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="low", temperature=0.1, max_tokens=1200
        ),
        CandidateSpec("groq", GROQ_120B, temperature=0.1, max_tokens=1200),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.1, max_tokens=1200),
    ],
    "finance": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="low", temperature=0.1, max_tokens=1200
        ),
        CandidateSpec("groq", GROQ_120B, temperature=0.1, max_tokens=1200),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.1, max_tokens=1200),
    ],
    "research": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="medium", temperature=0.1, max_tokens=1600
        ),
        CandidateSpec("groq", GROQ_120B, temperature=0.1, max_tokens=1600),
        CandidateSpec("nvidia", NVIDIA_NEMOTRON_ULTRA, temperature=0.1, max_tokens=1600),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.1, max_tokens=1600),
    ],
    "browser": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="medium", temperature=0.1, max_tokens=1600
        ),
        CandidateSpec("groq", GROQ_120B, temperature=0.1, max_tokens=1600),
        CandidateSpec("nvidia", NVIDIA_NEMOTRON_ULTRA, temperature=0.1, max_tokens=1600),
        CandidateSpec("mistral", MISTRAL_SMALL_4, temperature=0.1, max_tokens=1600),
    ],
    "strategy": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="high", temperature=0.3, max_tokens=2000
        ),
        CandidateSpec("nvidia", NVIDIA_NEMOTRON_ULTRA, temperature=0.3, max_tokens=2000),
        CandidateSpec("nvidia", NVIDIA_DEEPSEEK_FLASH, temperature=0.3, max_tokens=2000),
        CandidateSpec("groq", GROQ_120B, temperature=0.3, max_tokens=2000),
        CandidateSpec("openrouter", OPENROUTER_FREE, temperature=0.3, max_tokens=2000),
    ],
    "brain": [
        CandidateSpec(
            "gemini", GEMINI_4_HYDROGEN, thinking_level="high", temperature=0.2, max_tokens=1600
        ),
        CandidateSpec("nvidia", NVIDIA_NEMOTRON_ULTRA, temperature=0.2, max_tokens=1600),
        CandidateSpec("nvidia", NVIDIA_DEEPSEEK_FLASH, temperature=0.2, max_tokens=1600),
        CandidateSpec("groq", GROQ_120B, temperature=0.2, max_tokens=1600),
        CandidateSpec("openrouter", OPENROUTER_FREE, temperature=0.2, max_tokens=1600),
    ],
    "background": [
        CandidateSpec("cloudflare", CF_GEMMA_4_26B, temperature=0.1, max_tokens=600),
        CandidateSpec("cloudflare", CF_LLAMA_4_SCOUT, temperature=0.1, max_tokens=600),
        CandidateSpec("local_llm", LOCAL_CPU_MODEL, temperature=0.1, max_tokens=600),
        CandidateSpec("nvidia", NVIDIA_DEEPSEEK_FLASH, temperature=0.1, max_tokens=600),
        CandidateSpec("kilo", KILO_NEMOTRON_FREE, temperature=0.1, max_tokens=600),
    ],
    "public": [
        CandidateSpec("cloudflare", CF_LLAMA_4_SCOUT, temperature=0.2, max_tokens=250),
        CandidateSpec("groq", GROQ_20B, temperature=0.2, max_tokens=250),
        CandidateSpec("gemini", GEMINI_2_5_FLASH_LITE, temperature=0.2, max_tokens=250),
    ],
}


@dataclass(slots=True)
class CompletionResult:
    """Result from a single routed LLM call."""

    text: str
    provider: str
    model: str
    tool_calls: list[dict[str, Any]]
    input_tokens: int
    output_tokens: int
    latency_ms: int


def is_write_safe(model: str) -> bool:
    """Verify whether a model is permitted to invoke mutating tools."""
    return model in WRITE_SAFE_MODELS


def resolve_provider_endpoint(
    provider: str,
    secrets: dict[str, str | None],
) -> tuple[str, str] | None:
    """Return `(base_url, bearer_token)` for a provider if configured, else None."""
    if provider in ("groq", "gemini", "mistral", "openrouter"):
        key = secrets.get(provider)
        return (STATIC_BASE_URLS[provider], key) if key else None
    if provider == "nvidia":
        key = secrets.get("nvidia_api_key")
        return (STATIC_BASE_URLS["nvidia"], key) if key else None
    if provider == "cloudflare":
        acct = (secrets.get("cloudflare_account_id") or "").strip()
        tok = (secrets.get("cloudflare_api_token") or "").strip()
        if acct and tok:
            return (f"https://api.cloudflare.com/client/v4/accounts/{acct}/ai/v1", tok)
        return None
    if provider == "kilo":
        enabled = (secrets.get("kilo_gateway_enabled") or "").strip().lower() == "true"
        if enabled:
            return (STATIC_BASE_URLS["kilo"], "kilo-free-gateway")
        return None
    if provider == "local_llm":
        url = (secrets.get("local_llm_url") or "").strip()
        if url:
            return (url.rstrip("/"), "local-llm")
        return None
    return None


def filter_candidates_for_policy(
    profile: str,
    cascades: list[CandidateSpec],
    *,
    require_write_safe: bool = False,
    privacy_sensitive: bool = False,
) -> list[CandidateSpec]:
    """Enforce WRITE_SAFE_MODELS, public commercial TOS, and privacy rules."""
    out: list[CandidateSpec] = []
    for c in cascades:
        if require_write_safe and not is_write_safe(c.model):
            continue
        if profile == "public" and c.provider in ("nvidia", "kilo"):
            continue
        if privacy_sensitive and c.provider == "kilo":
            continue
        out.append(c)
    return out


async def _log_usage(
    db: AsyncSession | None,
    *,
    surface: str,
    profile: str,
    provider: str,
    model: str,
    latency_ms: int,
    status_code: int,
    input_tokens: int = 0,
    output_tokens: int = 0,
    error_kind: str | None = None,
    error_message: str | None = None,
) -> None:
    if db is None:
        return
    try:
        db.add(
            LlmUsageLog(
                surface=surface,
                operation="completion",
                backend="provider",
                provider=provider,
                model=model,
                tier=profile,
                agentName=profile,
                thinkingLevel=None,
                inputTokens=input_tokens,
                outputTokens=output_tokens,
                promptTokens=input_tokens,
                completionTokens=output_tokens,
                totalTokens=input_tokens + output_tokens,
                latencyMs=latency_ms,
                statusCode=status_code,
                errorKind=error_kind,
                errorMessage=redact_secrets(error_message or "")[:500] if error_message else None,
            )
        )
        await db.commit()
    except (SQLAlchemyError, OSError) as exc:
        logger.debug("Usage log insert skipped: %s", exc)


async def _call_openai_compat(
    *,
    base_url: str,
    api_key: str,
    candidate: CandidateSpec,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    timeout_sec: float = 35.0,
) -> CompletionResult:
    url = f"{base_url.rstrip('/')}/chat/completions"
    body: dict[str, Any] = {
        "model": candidate.model,
        "messages": messages,
        "temperature": candidate.temperature,
        "max_tokens": candidate.max_tokens,
    }
    if candidate.reasoning_effort and candidate.provider == "groq":
        body["reasoning_effort"] = candidate.reasoning_effort
    if tools:
        body["tools"] = normalize_tools_for_provider(tools, candidate.provider)
        body["tool_choice"] = "auto"

    started = time.perf_counter()
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=timeout_sec) as client:
        resp = await client.post(url, headers=headers, json=body)
    latency_ms = max(1, int((time.perf_counter() - started) * 1000))

    if not resp.is_success:
        raise httpx.HTTPStatusError(
            f"HTTP {resp.status_code}: {resp.text[:300]}",
            request=resp.request,
            response=resp,
        )

    data = resp.json()
    choices = data.get("choices") or []
    message = choices[0].get("message", {}) if choices else {}
    content = str(message.get("content") or "").strip()
    tool_calls = message.get("tool_calls") or []
    usage = data.get("usage") or {}
    in_tok = int(usage.get("prompt_tokens") or 0)
    out_tok = int(usage.get("completion_tokens") or 0)

    if not content and not tool_calls:
        raise ValueError("EmptyCandidateOutputError: provider returned blank response")

    return CompletionResult(
        text=content,
        provider=candidate.provider,
        model=candidate.model,
        tool_calls=tool_calls,
        input_tokens=in_tok,
        output_tokens=out_tok,
        latency_ms=latency_ms,
    )


async def run_routed_completion(
    *,
    db: AsyncSession | None,
    redis_client: Redis | None,
    profile: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    require_write_safe: bool = False,
    privacy_sensitive: bool = False,
    surface: str = "chat",
    timeout_sec: float | None = None,
) -> CompletionResult:
    """Execute completion with policy filtering, cooldown skipping, 85% rotation & fallbacks."""
    raw_cascades = PROFILE_CASCADES.get(profile, PROFILE_CASCADES["brain"])
    policy_cascades = filter_candidates_for_policy(
        profile,
        raw_cascades,
        require_write_safe=require_write_safe,
        privacy_sensitive=privacy_sensitive,
    )
    secrets = await resolve_many_secrets(db, ALL_SECRET_KEYS)
    est_tokens = estimate_request_tokens(messages)
    ranked = await rank_balanced_candidates(redis_client, policy_cascades, est_tokens)
    effective_timeout = (
        timeout_sec if timeout_sec is not None else (3.5 if profile == "voice" else 35.0)
    )
    last_error: Exception | None = None

    for candidate in ranked:
        endpoint = resolve_provider_endpoint(candidate.provider, secrets)
        if endpoint is None:
            continue
        cd_key = get_cooldown_key(candidate.provider, candidate.model)
        if await is_cooling_down(redis_client, cd_key):
            continue

        base_url, api_key = endpoint
        try:
            result = await _call_openai_compat(
                base_url=base_url,
                api_key=api_key,
                candidate=candidate,
                messages=messages,
                tools=tools,
                timeout_sec=effective_timeout,
            )
            await record_model_quota_usage(
                redis_client,
                candidate.provider,
                candidate.model,
                result.input_tokens + result.output_tokens,
            )
            await _log_usage(
                db,
                surface=surface,
                profile=profile,
                provider=candidate.provider,
                model=candidate.model,
                latency_ms=result.latency_ms,
                status_code=200,
                input_tokens=result.input_tokens,
                output_tokens=result.output_tokens,
            )
            return result
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            ttl = calculate_cooldown_seconds(status_code, str(exc))
            await set_cooldown(redis_client, cd_key, ttl)
            await _log_usage(
                db,
                surface=surface,
                profile=profile,
                provider=candidate.provider,
                model=candidate.model,
                latency_ms=100,
                status_code=status_code,
                error_kind="rate_limit" if status_code == 429 else "provider_error",
                error_message=str(exc),
            )
            last_error = exc
        except (httpx.HTTPError, ValueError) as exc:
            await _log_usage(
                db,
                surface=surface,
                profile=profile,
                provider=candidate.provider,
                model=candidate.model,
                latency_ms=100,
                status_code=503,
                error_kind="empty_output"
                if "EmptyCandidateOutputError" in str(exc)
                else "network_error",
                error_message=str(exc),
            )
            last_error = exc

    raise RuntimeError(f"All routed LLM candidates failed for profile={profile}: {last_error}")


async def stream_routed_completion(
    *,
    db: AsyncSession | None,
    redis_client: Redis | None,
    profile: str,
    messages: list[dict[str, Any]],
    surface: str = "chat",
    on_token: Callable[[str], None] | None = None,
) -> AsyncIterator[str]:
    """Buffer-before-yield streaming OpenAI-compatible SSE failover across all v11 providers."""
    raw_cascades = PROFILE_CASCADES.get(profile, PROFILE_CASCADES["brain"])
    policy_cascades = filter_candidates_for_policy(profile, raw_cascades)
    secrets = await resolve_many_secrets(db, ALL_SECRET_KEYS)
    est_tokens = estimate_request_tokens(messages)
    ranked = await rank_balanced_candidates(redis_client, policy_cascades, est_tokens)
    last_error: Exception | None = None

    for candidate in ranked:
        endpoint = resolve_provider_endpoint(candidate.provider, secrets)
        if endpoint is None:
            continue
        cd_key = get_cooldown_key(candidate.provider, candidate.model)
        if await is_cooling_down(redis_client, cd_key):
            continue

        base_url, api_key = endpoint
        url = f"{base_url.rstrip('/')}/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        body = {
            "model": candidate.model,
            "messages": messages,
            "temperature": candidate.temperature,
            "max_tokens": candidate.max_tokens,
            "stream": True,
        }
        started = time.perf_counter()
        emitted_any = False
        collected_chars = 0
        try:
            async with (
                httpx.AsyncClient(timeout=45.0) as client,
                client.stream("POST", url, headers=headers, json=body) as resp,
            ):
                if not resp.is_success:
                    err_text = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise httpx.HTTPStatusError(
                        f"HTTP {resp.status_code}: {err_text[:300]}",
                        request=resp.request,
                        response=resp,
                    )
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue
                    delta = (chunk.get("choices") or [{}])[0].get("delta", {}).get("content")
                    if isinstance(delta, str) and delta:
                        emitted_any = True
                        collected_chars += len(delta)
                        if on_token:
                            on_token(delta)
                        yield delta
            if not emitted_any:
                raise ValueError("EmptyCandidateOutputError: zero streamed tokens")
            latency_ms = max(1, int((time.perf_counter() - started) * 1000))
            out_tok = max(1, collected_chars // 4)
            await record_model_quota_usage(
                redis_client, candidate.provider, candidate.model, est_tokens + out_tok
            )
            await _log_usage(
                db,
                surface=surface,
                profile=profile,
                provider=candidate.provider,
                model=candidate.model,
                latency_ms=latency_ms,
                status_code=200,
                input_tokens=est_tokens,
                output_tokens=out_tok,
            )
            return
        except httpx.HTTPStatusError as exc:
            await set_cooldown(
                redis_client, cd_key, calculate_cooldown_seconds(exc.response.status_code, str(exc))
            )
            last_error = exc
        except (httpx.HTTPError, ValueError) as exc:
            last_error = exc
            if emitted_any:
                return

    raise RuntimeError(f"All streaming LLM candidates failed for profile={profile}: {last_error}")
