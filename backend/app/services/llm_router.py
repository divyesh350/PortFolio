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

import contextlib
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_http_client
from app.db.models.jarvis import JarvisSettings
from app.services.secrets import resolve_many_secrets

logger = logging.getLogger(__name__)

COOLDOWN_PREFIX = "jarvis:llm:cooldown:"
RR_CURSOR_KEY = "jarvis:llm:rr_cursor"
WRITE_TOOL_NAMES = frozenset({"propose_crud", "gmail_propose_send", "browser_open_or_apply"})
_FAST_TOOL_MODEL_IDS = frozenset(
    {
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "llama-3.3-70b-versatile",
        "openai/gpt-oss-120b",
        "nvidia/nemotron-3.5-lightning-30b-a3b",
        "nvidia/nemotron-3.5-bolt-e4b",
        "z-ai/glm-5.3-flash",
        "mistral-small-latest",
        "mistralai/mistral-small-3.1-24b-instruct:free",
        "meta-llama/llama-3.3-70b-instruct:free",
        "gpt-4o-mini",
        "claude-3-5-haiku-latest",
        "google/gemini-2.5-flash",
    }
)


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


MODEL_CATALOG: tuple[ModelSpec, ...] = (
    # Free-first / Free-tier top models
    ModelSpec(
        "gemini", "gemini-2.5-pro", "Gemini 2.5 Pro (Free Tier)", "free", 94, True, True, True
    ),
    ModelSpec("gemini", "gemini-2.5-flash", "Gemini 2.5 Flash (Free Tier)", "free", 90, True, True),
    ModelSpec("groq", "llama-3.3-70b-versatile", "Groq Llama 3.3 70B", "free", 88, True, True),
    ModelSpec("groq", "openai/gpt-oss-120b", "Groq GPT-OSS 120B", "free", 91, True, True),
    ModelSpec("groq", "qwen/qwen3-32b", "Groq Qwen 3 32B", "free", 85, True, True, True),
    ModelSpec(
        "openrouter",
        "qwen/qwen3-235b-a22b:free",
        "OpenRouter Qwen3 235B (Free)",
        "free",
        92,
        True,
        True,
        True,
    ),
    ModelSpec(
        "openrouter",
        "deepseek/deepseek-r1-0528:free",
        "OpenRouter DeepSeek R1 (Free)",
        "free",
        93,
        False,
        False,
        True,
    ),
    ModelSpec(
        "openrouter",
        "meta-llama/llama-3.3-70b-instruct:free",
        "OpenRouter Llama 3.3 70B (Free)",
        "free",
        87,
        True,
        True,
    ),
    ModelSpec(
        "openrouter",
        "mistralai/mistral-small-3.1-24b-instruct:free",
        "OpenRouter Mistral Small 3.1 (Free)",
        "free",
        83,
        True,
        True,
    ),
    ModelSpec("mistral", "mistral-large-latest", "Mistral Large", "free", 86, True, True),
    ModelSpec("mistral", "mistral-small-latest", "Mistral Small", "free", 82, True, True),
    ModelSpec("gemini", "gemini-2.5-flash-lite", "Gemini 2.5 Flash-Lite", "free", 78, True, True),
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
    # NVIDIA NIM — Free-tier models only (https://build.nvidia.com/models)
    ModelSpec(
        "nvidia",
        "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "NVIDIA Nemotron 3.5 Super 120B (Free · Agentic/Coding)",
        "free",
        93,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "nvidia/nemotron-3-ultra-550b-a55b",
        "NVIDIA Nemotron 3 Ultra 550B (Free · Deep Reasoning)",
        "free",
        94,
        True,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "nvidia/nemotron-3.5-lightning-30b-a3b",
        "NVIDIA Nemotron 3.5 Lightning 30B (Free · Fast Tools)",
        "free",
        87,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "nvidia/nemotron-3.5-bolt-e4b",
        "NVIDIA Nemotron 3.5 Bolt (Free · Ultra-Fast)",
        "free",
        82,
        True,
        False,
    ),
    ModelSpec(
        "nvidia",
        "qwen/qwen4-35b-a3b",
        "NVIDIA Qwen4 35B-A3B (Free · Coding/Math)",
        "free",
        90,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "moonshotai/kimi-k3.1-pro",
        "NVIDIA Kimi K3.1 Pro (Free · Synthesis)",
        "free",
        91,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "z-ai/glm-5.3-flash",
        "NVIDIA GLM 5.3 Flash (Free · Fast Chat)",
        "free",
        88,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "minimaxai/minimax-m3.1-flash",
        "NVIDIA MiniMax M3.1 Flash (Free · Reasoning)",
        "free",
        87,
        True,
        True,
        True,
    ),
    ModelSpec(
        "nvidia",
        "google/gemma-3-12b-it",
        "NVIDIA Gemma 3 12B IT (Free · General)",
        "free",
        84,
        False,
        False,
    ),
)

PROVIDER_LABELS: dict[str, str] = {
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
    raw = await resolve_many_secrets(db, list(PROVIDER_LABELS.keys()))
    return {k: v for k, v in raw.items() if v}


async def list_available_models(db: AsyncSession | None) -> dict[str, Any]:
    """Return dynamically unlocked providers & models based on configured API keys."""
    keys = await get_configured_provider_keys(db)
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
) -> tuple[list[ModelSpec], dict[str, str]]:
    """Rank candidate models using free-first best policy + per-agent & user overrides."""
    keys = await get_configured_provider_keys(db)
    if not keys:
        return [], {}

    policy = "free_first_best"
    agent_overrides: dict[str, Any] = {}
    if db is not None:
        try:
            settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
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

    pool = [
        m
        for m in MODEL_CATALOG
        if m.provider in keys
        and (not require_tools or (m.supports_tools and not m.is_reasoning))
        and (not require_write_safe or m.write_safe)
    ]

    # Filter out cooled-down models when healthy ones remain
    healthy: list[ModelSpec] = []
    cooled: list[ModelSpec] = []
    for m in pool:
        if await _is_in_cooldown(redis_client, m.provider, m.model_id):
            cooled.append(m)
        else:
            healthy.append(m)

    if prefer_fast_non_reasoning:
        # Tool-selection hops prioritize fast non-reasoning models while still keeping free first
        def _fast_rank(m: ModelSpec) -> tuple[int, int, int]:
            tier_rank = 0 if m.tier == "free" else 1
            fast_rank = 0 if m.model_id in _FAST_TOOL_MODEL_IDS else 1
            return (tier_rank, fast_rank, -m.quality_score)

        healthy.sort(key=_fast_rank)
    elif policy == "best_quality":
        healthy.sort(key=lambda m: m.quality_score, reverse=True)
    else:
        # Free-first best: free models with quality >= 85 rotate fairly, then lower free, then paid
        free_top = [m for m in healthy if m.tier == "free" and m.quality_score >= 85]
        free_rest = [m for m in healthy if m.tier == "free" and m.quality_score < 85]
        paid = [m for m in healthy if m.tier != "free"]
        free_top.sort(key=lambda m: m.quality_score, reverse=True)
        if len(free_top) > 1:
            offset = await _next_rr_offset(redis_client) % min(len(free_top), 4)
            free_top = free_top[offset:] + free_top[:offset]
        free_rest.sort(key=lambda m: m.quality_score, reverse=True)
        paid.sort(key=lambda m: m.quality_score, reverse=True)
        healthy = free_top + free_rest + paid

    ordered = healthy + cooled

    # Pin explicit override at index 0 only if it satisfies tool & write-safety constraints
    if eff_provider and eff_provider in keys:
        if eff_model:
            catalog_match = next(
                (
                    m
                    for m in MODEL_CATALOG
                    if m.provider == eff_provider and m.model_id == eff_model
                ),
                None,
            )
            pinned = catalog_match or ModelSpec(
                eff_provider, eff_model, f"{eff_provider}/{eff_model}", "custom", 100
            )
            allowed = (
                not require_tools or (pinned.supports_tools and not pinned.is_reasoning)
            ) and (not require_write_safe or pinned.write_safe)
            if allowed:
                ordered = [pinned] + [
                    m
                    for m in ordered
                    if not (m.provider == eff_provider and m.model_id == eff_model)
                ]
        else:
            same_prov = [m for m in ordered if m.provider == eff_provider]
            other_prov = [m for m in ordered if m.provider != eff_provider]
            ordered = same_prov + other_prov
    elif eff_model:
        matching = [m for m in ordered if m.model_id == eff_model]
        rest = [m for m in ordered if m.model_id != eff_model]
        ordered = matching + rest

    return ordered, keys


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
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {api_key}", **(extra_headers or {})}
    payload: dict[str, Any] = {
        "model": model_id,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if tools:
        payload["tools"] = tools
        if isinstance(tool_choice, str) and tool_choice not in ("auto", "none", "required"):
            payload["tool_choice"] = {"type": "function", "function": {"name": tool_choice}}
        elif tool_choice is not None:
            payload["tool_choice"] = tool_choice
        else:
            payload["tool_choice"] = "auto"

    client = get_http_client()
    if on_token is not None and not tools:
        stream_payload = {**payload, "stream": True}
        chunks: list[str] = []
        async with client.stream(
            "POST",
            f"{base_url}/chat/completions",
            headers=headers,
            json=stream_payload,
            timeout=35.0,
        ) as resp:
            if resp.status_code in (402, 429, 503):
                body_text = (await resp.aread()).decode("utf-8", errors="ignore")
                raise RuntimeError(f"RATE_LIMIT:{resp.status_code}:{body_text[:160]}")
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
                delta = ((ev.get("choices") or [{}])[0].get("delta") or {}).get("content")
                if isinstance(delta, str) and delta:
                    chunks.append(delta)
                    await on_token(delta)
        return {"text": "".join(chunks).strip(), "tool_calls": [], "streamed": bool(chunks)}

    resp = await client.post(
        f"{base_url}/chat/completions", headers=headers, json=payload, timeout=35.0
    )
    if resp.status_code in (402, 429, 503):
        raise RuntimeError(f"RATE_LIMIT:{resp.status_code}:{resp.text[:160]}")
    resp.raise_for_status()
    data = resp.json()

    choice = (data.get("choices") or [{}])[0] if isinstance(data, dict) else {}
    msg = (choice.get("message") or {}) if isinstance(choice, dict) else {}
    text = str(msg.get("content") or "").strip() if isinstance(msg, dict) else ""
    tool_calls_raw = (msg.get("tool_calls") or []) if isinstance(msg, dict) else []
    parsed_calls: list[dict[str, Any]] = []
    for tc in tool_calls_raw:
        fn = tc.get("function") or {}
        args_raw = fn.get("arguments") or "{}"
        try:
            args = json.loads(args_raw) if isinstance(args_raw, str) else dict(args_raw)
        except json.JSONDecodeError:
            args = {}
        parsed_calls.append(
            {
                "id": tc.get("id") or "",
                "name": fn.get("name") or "",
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
) -> dict[str, Any]:
    contents: list[dict[str, Any]] = []
    for m in messages:
        role = "model" if m.get("role") == "assistant" else "user"
        text = str(m.get("content") or "")
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})

    gen_cfg: dict[str, Any] = {"temperature": temperature, "maxOutputTokens": max_tokens}
    if tools and "2.5-flash" in model_id:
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
            f":streamGenerateContent?alt=sse&key={api_key}"
        )
        chunks: list[str] = []
        async with client.stream("POST", stream_url, json=body, timeout=35.0) as resp:
            if resp.status_code in (402, 429, 503):
                body_text = (await resp.aread()).decode("utf-8", errors="ignore")
                raise RuntimeError(f"RATE_LIMIT:{resp.status_code}:{body_text[:160]}")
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
                    if isinstance(part, dict) and part.get("text"):
                        delta = str(part["text"])
                        chunks.append(delta)
                        await on_token(delta)
        return {"text": "".join(chunks).strip(), "tool_calls": [], "streamed": bool(chunks)}

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent?key={api_key}"
    resp = await client.post(url, json=body, timeout=35.0)
    if resp.status_code in (402, 429, 503):
        raise RuntimeError(f"RATE_LIMIT:{resp.status_code}:{resp.text[:160]}")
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
        if part.get("text"):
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
        timeout=35.0,
    )
    if resp.status_code in (402, 429, 529):
        raise RuntimeError(f"RATE_LIMIT:{resp.status_code}:{resp.text[:160]}")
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
) -> dict[str, Any]:
    """Execute an LLM call with automatic free-first rotation and 429 cooldown failover."""
    is_tool_hop = bool(tools)
    has_write_tools = bool(
        tools and any((t.get("function") or {}).get("name") in WRITE_TOOL_NAMES for t in tools)
    )
    eff_max_tokens = max_tokens if max_tokens is not None else (400 if is_tool_hop else 1200)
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
    )
    if not candidates:
        return {
            "text": None,
            "tool_calls": [],
            "provider": "deterministic",
            "model": "deterministic",
            "attempts": [],
        }

    base_urls = {
        "groq": "https://api.groq.com/openai/v1",
        "openrouter": "https://openrouter.ai/api/v1",
        "mistral": "https://api.mistral.ai/v1",
        "nvidia": "https://integrate.api.nvidia.com/v1",
        "openai": "https://api.openai.com/v1",
        "deepseek": "https://api.deepseek.com",
    }

    messages_oa: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    for item in history or []:
        if item.get("content"):
            messages_oa.append({"role": item["role"], "content": item["content"]})
    messages_oa.append({"role": "user", "content": user_prompt})

    chat_turns = [*(history or []), {"role": "user", "content": user_prompt}]
    attempts: list[str] = []

    for spec in candidates[:6]:
        api_key = keys.get(spec.provider)
        if not api_key:
            continue
        attempts.append(_format_model_ref(spec.provider, spec.model_id))
        try:
            if spec.provider == "gemini":
                res = await _invoke_gemini(
                    api_key=api_key,
                    model_id=spec.model_id,
                    system_prompt=system_prompt,
                    messages=chat_turns,
                    tools=tools,
                    tool_choice=tool_choice,
                    max_tokens=eff_max_tokens,
                    temperature=eff_temp,
                    on_token=on_token,
                )
            elif spec.provider == "anthropic":
                res = await _invoke_anthropic(
                    api_key=api_key,
                    model_id=spec.model_id,
                    system_prompt=system_prompt,
                    messages=chat_turns,
                    tools=tools,
                    tool_choice=tool_choice,
                    max_tokens=eff_max_tokens,
                    temperature=eff_temp,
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
                    on_token=on_token,
                )

            if res.get("text") or res.get("tool_calls"):
                return {
                    **res,
                    "provider": spec.provider,
                    "model": _format_model_ref(spec.provider, spec.model_id),
                    "tier": spec.tier,
                    "attempts": attempts,
                }
        except RuntimeError as exc:
            if str(exc).startswith("RATE_LIMIT:"):
                logger.warning("LLM rate limit on %s/%s: %s", spec.provider, spec.model_id, exc)
                await _mark_cooldown(redis_client, spec.provider, spec.model_id, seconds=120)
            else:
                logger.warning("LLM error on %s/%s: %s", spec.provider, spec.model_id, exc)
        except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError) as exc:
            logger.warning("LLM invocation failed for %s/%s: %s", spec.provider, spec.model_id, exc)
            await _mark_cooldown(redis_client, spec.provider, spec.model_id, seconds=45)

    return {
        "text": None,
        "tool_calls": [],
        "provider": "deterministic",
        "model": "deterministic",
        "attempts": attempts,
    }
