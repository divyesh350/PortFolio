"""
File: llm_router.py
Description: Dynamic multi-provider LLM router with free-first best-model auto-rotation,
             Redis 429 circuit-breaker cooldowns, user per-agent overrides, and unified
             tool-calling support across Gemini, Groq, OpenRouter, Mistral, OpenAI,
             Anthropic, and DeepSeek.

Dependencies:
    - httpx
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from email.utils import parsedate_to_datetime
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_http_client, owned
from app.db.models.jarvis import JarvisSettings
from app.services.secrets import resolve_many_secrets

logger = logging.getLogger(__name__)

COOLDOWN_PREFIX = "jarvis:llm:cooldown:"
HEALTH_PREFIX = "jarvis:llm:health:"
TPM_PREFIX = "jarvis:llm:tpm:"
RR_CURSOR_KEY = "jarvis:llm:rr_cursor"
PROVIDER_TPM_CAPS = {
    "groq": 8_000,
    "gemini": 50_000,
    "nvidia": 40_000,
    "openrouter": 20_000,
}
_MIN_HEALTH_SAMPLES = 3
WRITE_TOOL_NAMES = frozenset(
    {"workspace_propose", "propose_crud", "gmail_propose_send", "browser_open_or_apply"}
)
_FAST_TOOL_MODEL_IDS = frozenset(
    {
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash",
        "gemini-2.5-flash-lite",
        "openai/gpt-oss-20b",
        "qwen/qwen3.8-27b",
        "nvidia/nemotron-3.5-bolt-e4b",
        "gpt-4o-mini",
        "mistral-small-latest",
    }
)
PAID_POLICIES = frozenset({"best_quality", "hybrid"})
GROQ_FREE_REQUEST_TOKEN_CAP = 8_000
GROQ_413_RETRY_WINDOW = 4_096
DEFAULT_HTTP_TIMEOUT_S = 8.0
NVIDIA_HTTP_TIMEOUT_S = 18.0
DEFAULT_ATTEMPT_TIMEOUT_S = 10.0
NVIDIA_ATTEMPT_TIMEOUT_S = 20.0
_SECRETISH_RE = re.compile(
    r"(?i)(?:bearer\s+[a-z0-9._\-]+|sk-[a-z0-9_\-]{8,}|gsk_[a-z0-9_\-]{8,}|"
    r"api[_-]?key[\"']?\s*[:=]\s*[\"']?[^\s\"']+)"
)
HELIUM = "gemini-helium"
REASONING_ORDER = (HELIUM, "gemini-4-hydrogen", "gemini-3.8-flash", "openai/gpt-oss-120b")
TASK_PROFILES = {
    "classify": (("gemini-3.5-flash-lite", "openai/gpt-oss-20b"), 600),
    "tool_select": (("gemini-3.8-flash", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"), 400),
    "plan": ((HELIUM, "gemini-4-hydrogen", "openai/gpt-oss-120b"), 4000),
    "synth": ((HELIUM, "gemini-4-hydrogen", "openai/gpt-oss-120b"), 2400),
    "swarm_worker": (("gemini-3.8-flash", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"), 1200),
    "voice": (("openai/gpt-oss-20b", "gemini-3.5-flash-lite"), 400),
    "public": (("nvidia/nemotron-3.5-bolt-e4b",), 300),
}
LONG_TASK_TYPES = frozenset({"plan", "synth", "swarm_worker"})
AGENT_PREFERENCES = {
    "auto": REASONING_ORDER,
    "voice": ("openai/gpt-oss-20b", "gemini-3.5-flash-lite", "nvidia/nemotron-3.5-bolt-e4b"),
    "life_os": ("gemini-3.5-flash-lite", "openai/gpt-oss-20b"),
    "gmail": ("gemini-3.5-flash-lite", "openai/gpt-oss-20b"),
    "research": REASONING_ORDER,
    "obsidian": REASONING_ORDER,
    "browser": REASONING_ORDER,
    "skills": REASONING_ORDER,
    "strategy": REASONING_ORDER,
}


@dataclass(frozen=True, slots=True)
class ModelSpec:
    """Metadata for a routable LLM across configured providers."""

    provider: str
    model_id: str
    label: str
    tier: str  # "free" | "low_cost" | "flagship"
    quality_score: int  # 1..100
    supports_tools: bool = True
    write_safe: bool = True
    is_reasoning: bool = False
    context_window: int = 32_768
    supports_streaming: bool = True


def request_window_for_spec(spec: ModelSpec) -> int:
    """Return the assembly window for a candidate, capping Groq to free-tier TPM."""
    window = int(spec.context_window or 32_768)
    if spec.provider == "groq":
        window = min(window, GROQ_FREE_REQUEST_TOKEN_CAP)
    return window


def output_headroom_for_spec(spec: ModelSpec, *, has_tools: bool, max_tokens: int) -> int:
    """Reserve completion tokens so Groq prompt + max_tokens stays inside the TPM cap."""
    base = 400 if has_tools else 1_200
    if spec.provider == "groq":
        return max(base, int(max_tokens or base))
    return base


def sanitize_provider_error(text: str, *, limit: int = 240) -> str:
    """Return a short provider error snippet with credential-looking values removed."""
    cleaned = _SECRETISH_RE.sub("[redacted]", text or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:limit]


def _sanitize_groq_tools(tools: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    """Normalize tool JSON Schema so Groq does not reject empty or free-form objects."""
    if not tools:
        return tools
    sanitized: list[dict[str, Any]] = []
    for tool in tools:
        cloned = json.loads(json.dumps(tool))
        function = cloned.get("function")
        if not isinstance(function, dict):
            sanitized.append(cloned)
            continue
        params = function.get("parameters")
        if isinstance(params, dict):
            params.setdefault("type", "object")
            properties = params.get("properties")
            if not isinstance(properties, dict):
                properties = {}
                params["properties"] = properties
            if params.get("required") == []:
                params.pop("required", None)
            for schema in properties.values():
                if (
                    isinstance(schema, dict)
                    and schema.get("type") == "object"
                    and "properties" not in schema
                ):
                    schema["properties"] = {}
                    schema.setdefault("additionalProperties", True)
            function["parameters"] = params
        cloned["function"] = function
        sanitized.append(cloned)
    return sanitized


def _http_timeout_for(provider: str, remaining_s: float) -> float:
    if provider == "nvidia":
        return min(NVIDIA_HTTP_TIMEOUT_S, max(DEFAULT_HTTP_TIMEOUT_S, remaining_s - 0.25))
    return DEFAULT_HTTP_TIMEOUT_S


def _attempt_timeout_for(provider: str, remaining_s: float, *, task_type: str = "chat") -> float:
    cap = NVIDIA_ATTEMPT_TIMEOUT_S if provider == "nvidia" else DEFAULT_ATTEMPT_TIMEOUT_S
    if task_type in LONG_TASK_TYPES:
        cap = max(cap, 18.0)
    return min(cap, max(0.1, remaining_s))


def _tpm_key(provider: str, model_id: str) -> str:
    minute = int(time.time() // 60)
    return f"{TPM_PREFIX}{provider}:{model_id}:{minute}"


async def record_token_usage(
    redis_client: Redis | None, provider: str, model_id: str, tokens: int
) -> None:
    if redis_client is None or tokens <= 0:
        return
    key = _tpm_key(provider, model_id)
    with contextlib.suppress(RedisError, OSError, ValueError, TypeError):
        await redis_client.incrby(key, int(tokens))
        await redis_client.expire(key, 120)


async def tokens_used_this_minute(redis_client: Redis | None, provider: str, model_id: str) -> int:
    if redis_client is None:
        return 0
    try:
        raw = await redis_client.get(_tpm_key(provider, model_id))
        return int(raw or 0)
    except (RedisError, OSError, ValueError, TypeError):
        return 0


async def provider_has_tpm_headroom(
    redis_client: Redis | None, provider: str, model_id: str, *, need: int = 800
) -> bool:
    cap = PROVIDER_TPM_CAPS.get(provider)
    if cap is None:
        return True
    used = await tokens_used_this_minute(redis_client, provider, model_id)
    if provider == "groq":
        used = max(used, await tokens_used_this_minute(redis_client, provider, "*"))
    return used + max(0, need) <= cap


MODEL_CATALOG: tuple[ModelSpec, ...] = (
    ModelSpec(
        "gemini", HELIUM, "Gemini Helium", "free", 96, is_reasoning=True, context_window=1_000_000
    ),
    ModelSpec(
        "gemini", "gemini-4-hydrogen", "Gemini 4 Hydrogen", "free", 96, True, True, True, 1_000_000
    ),
    ModelSpec(
        "gemini", "gemini-3.8-flash", "Gemini 3.8 Flash", "free", 94, True, True, False, 1_000_000
    ),
    ModelSpec(
        "gemini",
        "gemini-3.5-flash-lite",
        "Gemini 3.5 Flash-Lite",
        "free",
        87,
        True,
        True,
        False,
        1_000_000,
    ),
    ModelSpec(
        "gemini",
        "gemini-2.5-flash-lite",
        "Gemini 2.5 Flash-Lite",
        "free",
        78,
        True,
        True,
        False,
        1_000_000,
    ),
    ModelSpec(
        "groq", "openai/gpt-oss-20b", "Groq GPT-OSS 20B", "free", 86, True, True, False, 131_072
    ),
    ModelSpec(
        "groq", "openai/gpt-oss-120b", "Groq GPT-OSS 120B", "free", 92, True, True, False, 131_072
    ),
    ModelSpec(
        "groq", "qwen/qwen3.8-27b", "Groq Qwen 3.8 27B", "free", 89, True, True, False, 131_072
    ),
    ModelSpec("openrouter", "z-ai/glm-5.3:free", "GLM 5.3 Free", "free", 93, False, False, True),
    ModelSpec(
        "openrouter",
        "nvidia/nemotron-3-ultra-550b-a55b:free",
        "Nemotron Ultra Free",
        "free",
        94,
        False,
        False,
        True,
    ),
    ModelSpec(
        "openrouter", "google/gemma-4-31b-it:free", "Gemma 4 31B Free", "free", 88, False, False
    ),
    ModelSpec(
        "openrouter", "recursive/flint-v1.1:free", "Flint 1.1 Free", "free", 88, False, False
    ),
    ModelSpec("openrouter", "openrouter/free", "OpenRouter Free Router", "free", 75, False, False),
    ModelSpec("mistral", "mistral-large-latest", "Mistral Large", "flagship", 86),
    ModelSpec("mistral", "mistral-small-latest", "Mistral Small", "low_cost", 82),
    # Paid / Flagship models (unlocked when user provides keys & requests or free exhausted)
    ModelSpec(
        "anthropic", "claude-sonnet-4-20250514", "Claude Sonnet 4", "flagship", 97, True, True
    ),
    ModelSpec("openai", "gpt-4o", "GPT-4o", "flagship", 95, True, True),
    ModelSpec("openai", "o4-mini", "OpenAI o4-mini", "low_cost", 92, True, True, True),
    ModelSpec("openai", "gpt-4o-mini", "GPT-4o mini", "low_cost", 84, True, True),
    ModelSpec(
        "anthropic", "claude-3-5-haiku-latest", "Claude 3.5 Haiku", "low_cost", 85, True, True
    ),
    ModelSpec("deepseek", "deepseek-chat", "DeepSeek V3 Chat", "low_cost", 89, True, True),
    ModelSpec("deepseek", "deepseek-reasoner", "DeepSeek R1", "low_cost", 91, False, False, True),
    ModelSpec(
        "openrouter",
        "google/gemini-2.5-flash",
        "OpenRouter Gemini 2.5 Flash",
        "low_cost",
        89,
        True,
        True,
    ),
    ModelSpec(
        "openrouter",
        "anthropic/claude-sonnet-4",
        "OpenRouter Claude Sonnet 4",
        "flagship",
        97,
        True,
        True,
    ),
    # Free development endpoints, subject to the account's trial entitlement.
    ModelSpec(
        "nvidia",
        "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "Nemotron Super VL",
        "free",
        93,
        False,
        False,
    ),
    ModelSpec("nvidia", "qwen/qwen4-35b-a3b", "Qwen4 35B", "free", 90, False, False),
    ModelSpec("nvidia", "nvidia/nemotron-3.5-bolt-e4b", "Nemotron Bolt", "free", 82, False, False),
    # Optional single-instance local JARVIS Core (Q4_K_M on internal AVX llama.cpp server).
    # write_safe=False ensures backend write-gated calls stay on verified cloud models.
    ModelSpec(
        "local",
        "jarvis-core-v1",
        "JARVIS Core v1 (Local Q4_K_M)",
        "free",
        78,
        supports_tools=False,
        write_safe=False,
        is_reasoning=False,
        context_window=2_048,
        supports_streaming=False,
    ),
)

PROVIDER_LABELS: dict[str, str] = {
    "local": "JARVIS Core (Local)",
    "gemini": "Google Gemini",
    "groq": "Groq Cloud",
    "openrouter": "OpenRouter",
    "mistral": "Mistral AI",
    "nvidia": "NVIDIA NIM (Free)",
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "deepseek": "DeepSeek",
}


async def get_configured_provider_keys(db: AsyncSession | None) -> dict[str, str]:
    """Return map of provider -> API key for all configured LLM providers."""
    raw = await resolve_many_secrets(db, [k for k in PROVIDER_LABELS if k != "local"])
    keys = {k: v for k, v in raw.items() if v}
    from app.services.local_inference import local_base_url, local_inference_enabled

    if local_inference_enabled() and local_base_url():
        keys["local"] = "local-internal"
    return keys


async def list_available_models(db: AsyncSession | None) -> dict[str, Any]:
    """Return dynamically unlocked providers & models based on configured API keys."""
    keys = await get_configured_provider_keys(db)
    from app.core.config import get_settings

    policy = get_settings()
    providers_out: list[dict[str, Any]] = []
    for pid, label in PROVIDER_LABELS.items():
        configured = pid in keys
        models = [
            {
                "provider": m.provider,
                "modelId": m.model_id,
                "label": m.label,
                "tier": m.tier,
                "qualityScore": m.quality_score,
                "supportsTools": m.supports_tools,
                "writeSafe": m.write_safe,
            }
            for m in MODEL_CATALOG
            if m.provider == pid
        ]
        providers_out.append(
            {
                "id": pid,
                "label": label,
                "configured": configured,
                "privateAllowed": policy.allows_private(pid),
                "billingConfirmed": policy.gemini_billing_confirmed if pid == "gemini" else None,
                "models": models,
            }
        )
    return {
        "configuredProviders": list(keys.keys()),
        "providers": providers_out,
    }


async def _is_in_cooldown(redis_client: Redis | None, provider: str, model_id: str) -> bool:
    if redis_client is None:
        return False
    try:
        val = await redis_client.get(f"{COOLDOWN_PREFIX}{provider}:{model_id}")
        return val is not None
    except (RedisError, OSError):
        return False


async def _mark_cooldown(
    redis_client: Redis | None, provider: str, model_id: str, seconds: int = 90
) -> None:
    if redis_client is None:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.set(f"{COOLDOWN_PREFIX}{provider}:{model_id}", "1", ex=seconds)


async def _next_rr_offset(redis_client: Redis | None) -> int:
    if redis_client is None:
        return 0
    try:
        val = await redis_client.incr(RR_CURSOR_KEY)
        await redis_client.expire(RR_CURSOR_KEY, 86400)
        return int(val)
    except (RedisError, OSError):
        return 0


def _retry_delay(response: httpx.Response, *, default: int) -> int:
    """Honor seconds or HTTP-date Retry-After, capped at one day."""
    raw = response.headers.get("retry-after")
    if raw:
        try:
            value = float(raw)
        except ValueError:
            try:
                value = parsedate_to_datetime(raw).timestamp() - time.time()
            except (ValueError, TypeError, OverflowError):
                return default
        if math.isfinite(value):
            return max(1, min(86400, math.ceil(value)))
    return default


async def _record_model_health(
    redis_client: Redis | None,
    provider: str,
    model_id: str,
    task_type: str,
    *,
    ok: bool,
    latency_ms: float,
) -> None:
    """Record bounded time-windowed health metrics for task-aware ranking."""
    if redis_client is None:
        return
    key = f"{HEALTH_PREFIX}{provider}:{model_id}:{task_type or 'chat'}"
    with contextlib.suppress(RedisError, OSError, ValueError, TypeError):
        raw = await redis_client.get(key)
        data = json.loads(raw) if raw else {"ok": 0, "err": 0, "avgMs": 0.0}
        if ok:
            prev_ok = int(data.get("ok") or 0)
            prev_avg = float(data.get("avgMs") or 0.0)
            data["ok"] = prev_ok + 1
            data["avgMs"] = (
                latency_ms if prev_ok == 0 else round(prev_avg * 0.7 + latency_ms * 0.3, 1)
            )
        else:
            data["err"] = int(data.get("err") or 0) + 1
        # Time-bounded 6-hour health window so stale outages recover automatically.
        await redis_client.set(key, json.dumps(data), ex=21_600)


async def _load_model_health(
    redis_client: Redis | None,
    provider: str,
    model_id: str,
    task_type: str,
) -> dict[str, Any] | None:
    if redis_client is None:
        return None
    key = f"{HEALTH_PREFIX}{provider}:{model_id}:{task_type or 'chat'}"
    try:
        raw = await redis_client.get(key)
        if not raw:
            return None
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except (RedisError, OSError, ValueError, TypeError):
        return None


async def select_candidate_models(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    agent_id: str = "auto",
    provider_override: str | None = None,
    model_override: str | None = None,
    require_tools: bool = False,
    require_write_safe: bool = False,
    prefer_fast_non_reasoning: bool = False,
    task_type: str = "chat",
    min_context_window: int = 0,
    require_streaming: bool = False,
    isolated_keys: dict[str, str] | None = None,
) -> tuple[list[ModelSpec], dict[str, str]]:
    """Rank candidate models using free-first policy, capability filters, and task health."""
    keys = await get_configured_provider_keys(db) if isolated_keys is None else isolated_keys
    if not keys:
        return [], {}

    policy = "free_first_best"
    agent_overrides: dict[str, Any] = {}
    if db is not None:
        try:
            settings_row = (
                await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
            ).scalar_one_or_none()
            if isinstance(settings_row, JarvisSettings):
                policy = settings_row.llmRotationPolicy or "free_first_best"
                if isinstance(settings_row.agentModelOverrides, dict):
                    agent_overrides = settings_row.agentModelOverrides
        except Exception:
            pass

    eff_provider = (provider_override or "").strip().lower() or None
    eff_model = (model_override or "").strip() or None
    if not eff_provider and not eff_model and agent_id in agent_overrides:
        ov = agent_overrides.get(agent_id)
        if isinstance(ov, dict):
            eff_provider = (str(ov.get("provider") or "").strip().lower()) or None
            eff_model = (str(ov.get("model") or "").strip()) or None

    # Local JARVIS Core eligibility gate: never allow provider_override="local"
    # to bypass certification, kill-switch, mode, or capability gates.
    from app.services.local_inference import (
        check_profile_eligibility,
        is_breaker_open,
        is_kill_switch_active,
    )

    local_eligible = False
    if (
        "local" in keys
        and not require_tools
        and not require_write_safe
        and not require_streaming
        and not await is_kill_switch_active(redis_client)
        and not (redis_client is not None and await is_breaker_open(redis_client))
    ):
        ok_local, _local_reason, _manifest = check_profile_eligibility(task_type)
        local_eligible = ok_local

    paid_allowed = policy in PAID_POLICIES
    pool = [
        m
        for m in MODEL_CATALOG
        if m.provider in keys
        and (m.provider != "local" or local_eligible)
        and (paid_allowed or m.tier == "free")
        and (not require_tools or (m.supports_tools and not m.is_reasoning))
        and (not require_write_safe or m.write_safe)
        and (not require_streaming or m.supports_streaming)
        and m.context_window >= max(0, int(min_context_window or 0))
    ]
    healthy = [
        m
        for m in pool
        if not await _is_in_cooldown(redis_client, m.provider, m.model_id)
        and not await _is_in_cooldown(redis_client, m.provider, "*")
        and (
            redis_client is None
            or await provider_has_tpm_headroom(redis_client, m.provider, m.model_id)
        )
    ]
    prefs = (
        TASK_PROFILES[task_type][0]
        if task_type in TASK_PROFILES
        else AGENT_PREFERENCES.get(agent_id, AGENT_PREFERENCES["auto"])
    )
    # Load optional time-bounded health adjustments (require >= _MIN_HEALTH_SAMPLES before adjusting).
    health_bonus: dict[tuple[str, str], float] = {}
    for m in healthy:
        h = await _load_model_health(redis_client, m.provider, m.model_id, task_type)
        if h:
            ok_n = int(h.get("ok") or 0)
            err_n = int(h.get("err") or 0)
            total = ok_n + err_n
            if total >= _MIN_HEALTH_SAMPLES:
                success_rate = ok_n / total
                health_bonus[(m.provider, m.model_id)] = (success_rate - 0.85) * 20.0

    usage_metrics: dict[tuple[str, str], Any] = {}
    if db is not None:
        from app.services.llm_usage import load_usage_metrics

        usage_metrics = await load_usage_metrics(db)

    def rank(m: ModelSpec) -> tuple[int, int, int, float, float]:
        from app.services.llm_usage import (
            MIN_USAGE_SAMPLES,
            TIER_COST_RANK,
            empirical_failure_penalty,
            usage_sample_count,
        )

        tier_rank = 0 if policy == "best_quality" or m.tier == "free" else 1
        cost_rank = 0 if policy == "best_quality" else TIER_COST_RANK.get(m.tier, 9)
        fast_rank = (
            int(m.model_id not in _FAST_TOOL_MODEL_IDS)
            if prefer_fast_non_reasoning or policy == "performance" or task_type == "tool_select"
            else 0
        )
        preferred = prefs.index(m.model_id) if m.model_id in prefs else len(prefs)
        if policy == "best_quality":
            preferred = 0
        stats = usage_metrics.get((m.provider, m.model_id))
        samples = usage_sample_count(stats)
        usage_penalty = empirical_failure_penalty(stats) if samples >= MIN_USAGE_SAMPLES else 0.0
        adjusted_quality = (
            m.quality_score + health_bonus.get((m.provider, m.model_id), 0.0) - usage_penalty
        )
        unseen = 0 if samples >= MIN_USAGE_SAMPLES else 1
        if samples >= MIN_USAGE_SAMPLES or usage_metrics:
            return tier_rank, cost_rank, fast_rank, -adjusted_quality, unseen, preferred
        return tier_rank, cost_rank, fast_rank, preferred, -adjusted_quality

    if (
        paid_allowed
        and eff_provider in keys
        and eff_model
        and not require_tools
        and not require_write_safe
        and not any(m.provider == eff_provider and m.model_id == eff_model for m in MODEL_CATALOG)
        and not await _is_in_cooldown(redis_client, eff_provider, eff_model)
        and not await _is_in_cooldown(redis_client, eff_provider, "*")
    ):
        healthy.append(ModelSpec(eff_provider, eff_model, eff_model, "custom", 75, False, False))
    healthy.sort(key=rank)
    # First try one candidate per provider (independent quota), then alternatives.
    # Explicit override only reorders eligible, healthy candidates.
    if eff_provider or eff_model:
        healthy.sort(
            key=lambda m: (
                not (
                    (not eff_provider or m.provider == eff_provider)
                    and (not eff_model or m.model_id == eff_model)
                )
            )
        )
    ordered = []
    groups = (
        [healthy]
        if policy == "best_quality"
        else [[m for m in healthy if m.tier == "free"], [m for m in healthy if m.tier != "free"]]
    )
    for group in groups:
        seen = set()
        for m in group:
            if m.provider not in seen:
                ordered.append(m)
                seen.add(m.provider)
        ordered.extend(m for m in group if m not in ordered)
    return ordered, keys


async def list_eligible_models(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    require_tools: bool = False,
    free_only: bool = True,
    task_type: str = "chat",
) -> list[ModelSpec]:
    """Return healthy, permitted models for decision-time assignment."""
    ordered, _keys = await select_candidate_models(
        db,
        redis_client,
        require_tools=require_tools,
        task_type=task_type,
    )
    from app.core.config import get_settings

    out: list[ModelSpec] = []
    for spec in ordered:
        if free_only and spec.tier != "free":
            continue
        if not get_settings().allows_private(spec.provider):
            continue
        if not await provider_has_tpm_headroom(redis_client, spec.provider, spec.model_id):
            continue
        out.append(spec)
    return out


async def _invoke_openai_compatible(
    *,
    base_url: str,
    api_key: str,
    model_id: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
    max_tokens: int = 1200,
    temperature: float = 0.25,
    on_token: Callable[[str], Awaitable[None]] | None = None,
    timeout_s: float = DEFAULT_HTTP_TIMEOUT_S,
    json_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {api_key}", **(extra_headers or {})}
    groq_request = "api.groq.com" in base_url
    payload: dict[str, Any] = {
        "model": model_id,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if model_id.startswith("openai/gpt-oss-"):
        payload["reasoning_effort"] = "low"
    if tools:
        payload["tools"] = _sanitize_groq_tools(tools) if groq_request else tools
        if isinstance(tool_choice, str) and tool_choice not in ("auto", "none", "required"):
            payload["tool_choice"] = {"type": "function", "function": {"name": tool_choice}}
        elif tool_choice is not None:
            payload["tool_choice"] = tool_choice
        else:
            payload["tool_choice"] = "auto"
    if json_schema and not tools:
        payload["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "jarvis_json", "strict": True, "schema": json_schema},
        }

    if "openrouter.ai" in base_url and (
        model_id.endswith(":free") or model_id == "openrouter/free"
    ):
        payload["provider"] = {"max_price": {"prompt": 0, "completion": 0}}
    client = get_http_client()
    if on_token is not None and not tools:
        stream_payload = {**payload, "stream": True}
        chunks: list[str] = []
        async with client.stream(
            "POST",
            f"{base_url}/chat/completions",
            headers=headers,
            json=stream_payload,
            timeout=timeout_s,
        ) as resp:
            resp.raise_for_status()
            async for raw_line in resp.aiter_lines():
                line = raw_line.strip()
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    ev = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                if ev.get("error"):
                    raise RuntimeError("Provider stream returned an error")
                delta = ((ev.get("choices") or [{}])[0].get("delta") or {}).get("content")
                if isinstance(delta, str) and delta:
                    chunks.append(delta)
                    await on_token(delta)
        return {"text": "".join(chunks).strip(), "tool_calls": [], "streamed": bool(chunks)}

    resp = await client.post(
        f"{base_url}/chat/completions", headers=headers, json=payload, timeout=timeout_s
    )
    resp.raise_for_status()
    data = resp.json()

    choice = (data.get("choices") or [{}])[0] if isinstance(data, dict) else {}
    msg = (choice.get("message") or {}) if isinstance(choice, dict) else {}
    text = str(msg.get("content") or "").strip() if isinstance(msg, dict) else ""
    tool_calls_raw = (msg.get("tool_calls") or []) if isinstance(msg, dict) else []
    parsed_calls: list[dict[str, Any]] = []
    for tc in tool_calls_raw:
        fn = tc.get("function") or {}
        fn_name = str(fn.get("name") or "").strip()
        if not fn_name:
            continue
        args_raw = fn.get("arguments")
        if args_raw is None or args_raw == "":
            args: dict[str, Any] = {}
        elif isinstance(args_raw, dict):
            args = dict(args_raw)
        elif isinstance(args_raw, str):
            try:
                parsed = json.loads(args_raw)
            except json.JSONDecodeError:
                logger.warning("Dropping malformed tool call arguments for %s", fn_name)
                continue
            if not isinstance(parsed, dict):
                logger.warning("Dropping non-object tool call arguments for %s", fn_name)
                continue
            args = parsed
        else:
            continue
        parsed_calls.append(
            {
                "id": tc.get("id") or "",
                "name": fn_name,
                "arguments": args,
            }
        )
    return {"text": text, "tool_calls": parsed_calls}


async def _invoke_gemini(
    *,
    api_key: str,
    model_id: str,
    system_prompt: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] | None = None,
    max_tokens: int = 1200,
    temperature: float = 0.25,
    on_token: Callable[[str], Awaitable[None]] | None = None,
    json_schema: dict[str, Any] | None = None,
    timeout_s: float = 8.0,
) -> dict[str, Any]:
    contents: list[dict[str, Any]] = []
    for m in messages:
        role = "model" if m.get("role") == "assistant" else "user"
        text = str(m.get("content") or "")
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})

    gen_cfg: dict[str, Any] = {"temperature": temperature, "maxOutputTokens": max_tokens}
    if json_schema and not tools:
        gen_cfg["responseMimeType"] = "application/json"
        gen_cfg["responseSchema"] = json_schema
    if model_id == HELIUM:
        gen_cfg["thinkingConfig"] = {"thinkingLevel": "low"}
    elif tools and "2.5-flash" in model_id:
        gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}

    body: dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": gen_cfg,
    }
    if tools:
        body["tools"] = [
            {
                "functionDeclarations": [
                    {
                        "name": t["function"]["name"],
                        "description": t["function"].get("description", ""),
                        "parameters": t["function"].get("parameters", {"type": "object"}),
                    }
                    for t in tools
                ]
            }
        ]
        if isinstance(tool_choice, str) and tool_choice not in ("auto", "none"):
            body["toolConfig"] = {
                "functionCallingConfig": {
                    "mode": "ANY",
                    "allowedFunctionNames": [tool_choice],
                }
            }

    client = get_http_client()
    if on_token is not None and not tools:
        stream_url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}"
            ":streamGenerateContent?alt=sse"
        )
        chunks: list[str] = []
        async with client.stream(
            "POST", stream_url, headers={"x-goog-api-key": api_key}, json=body, timeout=timeout_s
        ) as resp:
            resp.raise_for_status()
            async for raw_line in resp.aiter_lines():
                line = raw_line.strip()
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                try:
                    ev = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                parts = (
                    ev.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                    if ev.get("candidates")
                    else []
                )
                for part in parts:
                    if isinstance(part, dict) and part.get("text") and not part.get("thought"):
                        delta = str(part["text"])
                        chunks.append(delta)
                        await on_token(delta)
        return {"text": "".join(chunks).strip(), "tool_calls": [], "streamed": bool(chunks)}

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
    resp = await client.post(url, headers={"x-goog-api-key": api_key}, json=body, timeout=timeout_s)
    resp.raise_for_status()
    data = resp.json()

    first_cand = (
        (data.get("candidates") or [{}])[0]
        if isinstance(data, dict) and data.get("candidates")
        else {}
    )
    cand_content = (first_cand.get("content") or {}) if isinstance(first_cand, dict) else {}
    parts = (cand_content.get("parts") or []) if isinstance(cand_content, dict) else []
    text_chunks: list[str] = []
    parsed_calls: list[dict[str, Any]] = []
    for idx, part in enumerate(parts):
        if not isinstance(part, dict):
            continue
        if part.get("text") and not part.get("thought"):
            text_chunks.append(str(part["text"]))
        if "functionCall" in part and isinstance(part["functionCall"], dict):
            fc = part["functionCall"]
            parsed_calls.append(
                {
                    "id": f"gem-{idx}",
                    "name": str(fc.get("name") or ""),
                    "arguments": dict(fc.get("args") or {}),
                }
            )
    return {"text": "\n".join(text_chunks).strip(), "tool_calls": parsed_calls}


async def _invoke_anthropic(
    *,
    api_key: str,
    model_id: str,
    system_prompt: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] | None = None,
    max_tokens: int = 1200,
    temperature: float = 0.25,
    timeout_s: float = 8.0,
) -> dict[str, Any]:
    anth_msgs = [
        {
            "role": "assistant" if m.get("role") == "assistant" else "user",
            "content": str(m.get("content") or ""),
        }
        for m in messages
        if str(m.get("content") or "").strip()
    ]
    body: dict[str, Any] = {
        "model": model_id,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "system": system_prompt,
        "messages": anth_msgs,
    }
    if tools:
        body["tools"] = [
            {
                "name": t["function"]["name"],
                "description": t["function"].get("description", ""),
                "input_schema": t["function"].get(
                    "parameters", {"type": "object", "properties": {}}
                ),
            }
            for t in tools
        ]
        if isinstance(tool_choice, str) and tool_choice not in ("auto", "none"):
            body["tool_choice"] = {"type": "tool", "name": tool_choice}
    client = get_http_client()
    resp = await client.post(
        "https://api.anthropic.com/v1/messages",
        headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        json=body,
        timeout=timeout_s,
    )
    resp.raise_for_status()
    data = resp.json()

    text_chunks: list[str] = []
    parsed_calls: list[dict[str, Any]] = []
    for block in data.get("content", []):
        if block.get("type") == "text":
            text_chunks.append(str(block.get("text") or ""))
        elif block.get("type") == "tool_use":
            parsed_calls.append(
                {
                    "id": str(block.get("id") or ""),
                    "name": str(block.get("name") or ""),
                    "arguments": dict(block.get("input") or {}),
                }
            )
    return {"text": "\n".join(text_chunks).strip(), "tool_calls": parsed_calls}


def _format_model_ref(provider: str, model_id: str) -> str:
    """Format canonical `provider/model_id` without duplicating an existing vendor prefix."""
    if provider == "gemini" or model_id.startswith(f"{provider}/"):
        return model_id
    return f"{provider}/{model_id}"


async def call_llm(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    system_prompt: str,
    user_prompt: str,
    history: list[dict[str, str]] | None = None,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] | None = None,
    agent_id: str = "auto",
    provider_override: str | None = None,
    model_override: str | None = None,
    max_tokens: int | None = None,
    temperature: float | None = None,
    on_token: Callable[[str], Awaitable[None]] | None = None,
    context_builder: Callable[[ModelSpec], tuple[str, str, list[dict[str, str]]]] | None = None,
    task_type: str | None = None,
    min_context_window: int = 0,
    free_only: bool = False,
    isolated_keys: dict[str, str] | None = None,
    json_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute an LLM call with free-first rotation, model-aware re-budgeting, and 429 failover."""
    is_tool_hop = bool(tools)
    eff_task = task_type or (
        "tool_select" if is_tool_hop else "voice" if agent_id == "voice" else "chat"
    )
    has_write_tools = bool(
        tools and any((t.get("function") or {}).get("name") in WRITE_TOOL_NAMES for t in tools)
    )
    # Keep tool-hop token cap strictly separate so final explanations are never truncated.
    eff_max_tokens = max_tokens if max_tokens is not None else (400 if is_tool_hop else 1600)
    if eff_task in TASK_PROFILES:
        cap = TASK_PROFILES[eff_task][1]
        eff_max_tokens = min(cap, max_tokens) if max_tokens is not None else cap
    eff_temp = temperature if temperature is not None else (0.15 if is_tool_hop else 0.25)

    candidates, keys = await select_candidate_models(
        db,
        redis_client,
        agent_id=agent_id,
        provider_override=provider_override,
        model_override=model_override,
        require_tools=is_tool_hop,
        require_write_safe=has_write_tools,
        prefer_fast_non_reasoning=is_tool_hop,
        task_type=eff_task,
        min_context_window=min_context_window,
        require_streaming=bool(on_token is not None and not is_tool_hop),
        **({"isolated_keys": isolated_keys} if isolated_keys is not None else {}),
    )
    if isolated_keys is not None:
        candidates = [
            m
            for m in candidates
            if m.provider in {"groq", "openrouter", "nvidia"}
            and not m.model_id.startswith("google/")
            and m.model_id != "openrouter/free"
            and m.tier == "free"
        ]
    if isolated_keys is None:
        from app.core.config import get_settings

        candidates = [m for m in candidates if get_settings().allows_private(m.provider)]
    if eff_task == "public":
        candidates = [
            m for m in candidates if m.model_id in TASK_PROFILES["public"][0] and m.tier == "free"
        ]
    # Keep local JARVIS Core strictly on validated everyday non-reasoning tasks.
    from app.services.local_inference import LOCAL_SAFE_TASKS, local_base_url

    if eff_task not in LOCAL_SAFE_TASKS or has_write_tools:
        candidates = [spec for spec in candidates if spec.provider != "local"]
    if free_only:
        candidates = [spec for spec in candidates if spec.tier == "free"]
    if not candidates:
        return {
            "text": None,
            "tool_calls": [],
            "provider": "deterministic",
            "model": "deterministic",
            "attempts": [],
            "providerUnavailable": True,
            "unavailableReason": "no_eligible_models",
        }

    base_urls = {
        "local": local_base_url(),
        "groq": "https://api.groq.com/openai/v1",
        "openrouter": "https://openrouter.ai/api/v1",
        "mistral": "https://api.mistral.ai/v1",
        "nvidia": "https://integrate.api.nvidia.com/v1",
        "openai": "https://api.openai.com/v1",
        "deepseek": "https://api.deepseek.com",
    }

    attempts: list[str] = []
    last_http_status: int | None = None
    last_error_detail = ""

    deadline = time.monotonic() + (40 if eff_task in LONG_TASK_TYPES else 24)
    emitted: list[str] = []

    async def track_token(delta: str) -> None:
        emitted.append(delta)
        if on_token is not None:
            await on_token(delta)

    def _budget_spec(spec: ModelSpec, *, shrunk: bool = False) -> ModelSpec:
        window = (
            GROQ_413_RETRY_WINDOW
            if shrunk and spec.provider == "groq"
            else request_window_for_spec(spec)
        )
        if window == spec.context_window:
            return spec
        return replace(spec, context_window=window)

    def _prompts_for(spec: ModelSpec) -> tuple[str, str, list[dict[str, str]]]:
        if context_builder is not None:
            return context_builder(spec)
        sys_text, user_text, hist = system_prompt, user_prompt, list(history or [])
        if spec.provider != "groq":
            return sys_text, user_text, hist
        from app.services.neural.context_assembler import estimate_tokens

        headroom = output_headroom_for_spec(spec, has_tools=bool(tools), max_tokens=eff_max_tokens)
        budget = max(512, spec.context_window - headroom)
        while hist and (
            estimate_tokens(sys_text)
            + estimate_tokens(user_text)
            + sum(estimate_tokens(item.get("content")) for item in hist)
            > budget
        ):
            hist.pop(0)
        overflow = (
            estimate_tokens(sys_text)
            + estimate_tokens(user_text)
            + sum(estimate_tokens(item.get("content")) for item in hist)
            - budget
        )
        if overflow > 0 and user_text:
            keep = max(80, len(user_text) - overflow * 4)
            user_text = user_text[:keep]
        return sys_text, user_text, hist

    for spec in candidates[:6]:
        if time.monotonic() >= deadline:
            break
        if await _is_in_cooldown(redis_client, spec.provider, "*"):
            continue
        api_key = keys.get(spec.provider)
        if not api_key:
            continue
        groq_shrunk = False
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            budget_spec = _budget_spec(spec, shrunk=groq_shrunk)
            # Re-budget prompt/history for the selected candidate model window on every attempt/failover.
            eff_system, eff_user, eff_history = _prompts_for(budget_spec)
            messages_oa: list[dict[str, Any]] = [{"role": "system", "content": eff_system}]
            for item in eff_history:
                if item.get("content"):
                    messages_oa.append({"role": item["role"], "content": item["content"]})
            messages_oa.append({"role": "user", "content": eff_user})
            chat_turns = [*eff_history, {"role": "user", "content": eff_user}]
            if not groq_shrunk:
                attempts.append(_format_model_ref(spec.provider, spec.model_id))
            attempt_started = time.monotonic()
            http_timeout = _http_timeout_for(spec.provider, remaining)
            if eff_task in LONG_TASK_TYPES:
                http_timeout = min(18.0, max(http_timeout, remaining - 0.25))
            try:
                async with asyncio.timeout(
                    _attempt_timeout_for(spec.provider, remaining, task_type=eff_task)
                ):
                    if spec.provider == "local":
                        from app.services.local_inference import invoke_local_chat

                        # Reserve time for cloud fallback inside the absolute deadline.
                        local_timeout = min(http_timeout, max(1.0, remaining - 2.0))
                        local_res = await invoke_local_chat(
                            messages=messages_oa,
                            model_id=spec.model_id,
                            max_tokens=eff_max_tokens,
                            temperature=eff_temp,
                            timeout_s=local_timeout,
                            expect_json=bool(json_schema),
                            redis_client=redis_client,
                            require_qualification=True,
                            profile=eff_task,
                        )
                        if local_res is None:
                            # Overload, timeout, unqualified, or invalid output -> cloud fallback
                            break
                        res = local_res
                    elif spec.provider == "gemini":
                        res = await _invoke_gemini(
                            api_key=api_key,
                            model_id=spec.model_id,
                            system_prompt=eff_system,
                            messages=chat_turns,
                            tools=tools,
                            tool_choice=tool_choice,
                            max_tokens=eff_max_tokens,
                            temperature=eff_temp,
                            on_token=track_token if on_token else None,
                            json_schema=json_schema,
                            timeout_s=http_timeout,
                        )
                    elif spec.provider == "anthropic":
                        res = await _invoke_anthropic(
                            api_key=api_key,
                            model_id=spec.model_id,
                            system_prompt=eff_system,
                            messages=chat_turns,
                            tools=tools,
                            tool_choice=tool_choice,
                            max_tokens=eff_max_tokens,
                            temperature=eff_temp,
                            timeout_s=http_timeout,
                        )
                    else:
                        extra = (
                            {"HTTP-Referer": "https://divyesh.mezudion.com", "X-Title": "JARVIS OS"}
                            if spec.provider == "openrouter"
                            else None
                        )
                        res = await _invoke_openai_compatible(
                            base_url=base_urls[spec.provider],
                            api_key=api_key,
                            model_id=spec.model_id,
                            messages=messages_oa,
                            tools=tools,
                            tool_choice=tool_choice,
                            extra_headers=extra,
                            max_tokens=eff_max_tokens,
                            temperature=eff_temp,
                            on_token=track_token if on_token else None,
                            timeout_s=http_timeout,
                            json_schema=json_schema,
                        )

                    if res.get("text") or res.get("tool_calls"):
                        elapsed_ms = (time.monotonic() - attempt_started) * 1000.0
                        await _record_model_health(
                            redis_client,
                            spec.provider,
                            spec.model_id,
                            eff_task,
                            ok=True,
                            latency_ms=elapsed_ms,
                        )
                        from app.services.neural.context_assembler import estimate_tokens

                        await record_token_usage(
                            redis_client,
                            spec.provider,
                            spec.model_id,
                            estimate_tokens(eff_system)
                            + estimate_tokens(eff_user)
                            + estimate_tokens(str(res.get("text") or "")),
                        )
                        if spec.provider == "groq":
                            await record_token_usage(
                                redis_client,
                                spec.provider,
                                "*",
                                estimate_tokens(eff_system) + estimate_tokens(eff_user),
                            )
                        reason = (
                            "explicit_override"
                            if (provider_override or model_override)
                            else f"{spec.tier}_task_{eff_task}_ranked"
                        )
                        from app.services.llm_usage import record_llm_usage_event

                        await record_llm_usage_event(
                            db,
                            provider=spec.provider,
                            model=spec.model_id,
                            surface=eff_task,
                            latency_ms=int((time.monotonic() - attempt_started) * 1000),
                            status="ok",
                            prompt_tokens_est=estimate_tokens(eff_system)
                            + estimate_tokens(eff_user),
                        )
                        return {
                            **res,
                            "provider": spec.provider,
                            "model": _format_model_ref(spec.provider, spec.model_id),
                            "tier": spec.tier,
                            "attempts": attempts,
                            "routingReason": reason,
                            "taskType": eff_task,
                        }
                break
            except httpx.HTTPStatusError as exc:
                await _record_model_health(
                    redis_client,
                    spec.provider,
                    spec.model_id,
                    eff_task,
                    ok=False,
                    latency_ms=(time.monotonic() - attempt_started) * 1000.0,
                )
                from app.services.llm_usage import record_llm_usage_event

                await record_llm_usage_event(
                    db,
                    provider=spec.provider,
                    model=spec.model_id,
                    surface=eff_task,
                    latency_ms=int((time.monotonic() - attempt_started) * 1000),
                    status="error",
                    rate_limit_reason=str(exc.response.status_code),
                )
                status = exc.response.status_code
                last_http_status = status
                last_error_detail = sanitize_provider_error(exc.response.text)
                logger.warning(
                    "LLM HTTP %s on %s/%s: %s",
                    status,
                    spec.provider,
                    spec.model_id,
                    last_error_detail or "no provider detail",
                )
                if status == 413 and spec.provider == "groq" and not groq_shrunk:
                    groq_shrunk = True
                    continue
                if status != 413:
                    scope = (
                        "*"
                        if status in (401, 402, 403)
                        or (status == 429 and spec.provider == "openrouter")
                        else spec.model_id
                    )
                    seconds = _retry_delay(
                        exc.response,
                        default=3600
                        if status in (401, 402, 403, 404)
                        else 120
                        if status == 429
                        else 45,
                    )
                    await _mark_cooldown(redis_client, spec.provider, scope, seconds)
                break
            except (
                RuntimeError,
                TimeoutError,
                httpx.HTTPError,
                KeyError,
                ValueError,
                TypeError,
                AttributeError,
            ) as exc:
                logger.warning(
                    "LLM invocation failed for %s/%s: %s",
                    spec.provider,
                    spec.model_id,
                    type(exc).__name__,
                )
                await _mark_cooldown(redis_client, spec.provider, spec.model_id, seconds=45)
                from app.services.llm_usage import record_llm_usage_event

                await record_llm_usage_event(
                    db,
                    provider=spec.provider,
                    model=spec.model_id,
                    surface=eff_task,
                    latency_ms=int((time.monotonic() - attempt_started) * 1000),
                    status="error",
                )
                break
            if emitted:
                return {
                    "text": "".join(emitted).strip(),
                    "tool_calls": [],
                    "provider": spec.provider,
                    "model": _format_model_ref(spec.provider, spec.model_id),
                    "attempts": attempts,
                    "streamed": True,
                    "incomplete": True,
                }
        if emitted:
            return {
                "text": "".join(emitted).strip(),
                "tool_calls": [],
                "provider": spec.provider,
                "model": _format_model_ref(spec.provider, spec.model_id),
                "attempts": attempts,
                "streamed": True,
                "incomplete": True,
            }

    failure = {
        "text": None,
        "tool_calls": [],
        "provider": "deterministic",
        "model": "deterministic",
        "attempts": attempts,
        "providerUnavailable": True,
        "unavailableReason": "all_providers_failed",
    }
    if last_http_status is not None:
        failure["lastHttpStatus"] = last_http_status
    if last_error_detail:
        failure["lastErrorDetail"] = last_error_detail
    return failure
