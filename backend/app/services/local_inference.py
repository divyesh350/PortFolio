"""
File: local_inference.py
Description: Optional local JARVIS Core (llama.cpp AVX) inference adapter.
             Defaults strictly OFF (`JARVIS_LOCAL_INFERENCE=1` required) and never
             authorizes writes — all mutations remain enforced by `JarvisProposal`.

Responsibilities:
    - Preserve Wave 5 default-off & measurement API compatibility.
    - Enforce a single shared concurrency slot (`JARVIS_LOCAL_MAX_CONCURRENT=1`)
      across all agents so RAM/CPU stay within the 3 GB / 4 vCPU budget.
    - Send non-thinking mode requests (`chat_template_kwargs: {"enable_thinking": false}`).
    - Return None / raise clean fallback errors on overload, timeout, or invalid JSON.

Dependencies:
    - httpx
    - app.core.utils.get_http_client

Used by:
    - backend/app/services/llm_router.py
    - backend/tests/test_wave5_gateway.py
    - backend/tests/test_wave5_ranking.py
    - backend/tests/test_jarvis_core_local_provider.py

Author: Divyesh
Created: 2026-12-25
"""

from __future__ import annotations

import asyncio
import json
import os
import resource
import time
from typing import Any

import httpx

DEFAULT_LOCAL_BASE_URL = "http://jarvis-core:8080/v1"
DEFAULT_LOCAL_MODEL_ID = "jarvis-core-v1"
DEFAULT_LOCAL_TIMEOUT_S = 15.0
DEFAULT_LOCAL_QUEUE_TIMEOUT_S = 0.25
LOCAL_SAFE_TASKS = frozenset({"classify", "voice", "chat", "tool_select"})

_LOCAL_SEMAPHORE: asyncio.Semaphore | None = None
_LOCAL_SEMAPHORE_LIMIT: int = 0


def local_inference_enabled(*, settings_flag: bool = False) -> bool:
    env_on = os.environ.get("JARVIS_LOCAL_INFERENCE", "").strip() == "1"
    return bool(settings_flag or env_on) and env_on


def local_base_url() -> str:
    return os.environ.get("JARVIS_LOCAL_BASE_URL", DEFAULT_LOCAL_BASE_URL).strip().rstrip("/")


def local_model_id() -> str:
    return os.environ.get("JARVIS_LOCAL_MODEL_ID", DEFAULT_LOCAL_MODEL_ID).strip()


def local_timeout_s() -> float:
    raw = os.environ.get("JARVIS_LOCAL_TIMEOUT_S", str(DEFAULT_LOCAL_TIMEOUT_S))
    try:
        return max(1.0, min(60.0, float(raw)))
    except ValueError:
        return DEFAULT_LOCAL_TIMEOUT_S


def local_max_concurrent() -> int:
    raw = os.environ.get("JARVIS_LOCAL_MAX_CONCURRENT", "1")
    try:
        return max(1, min(4, int(raw)))
    except ValueError:
        return 1


def local_queue_timeout_s() -> float:
    raw = os.environ.get("JARVIS_LOCAL_QUEUE_TIMEOUT_S", str(DEFAULT_LOCAL_QUEUE_TIMEOUT_S))
    try:
        return max(0.05, min(5.0, float(raw)))
    except ValueError:
        return DEFAULT_LOCAL_QUEUE_TIMEOUT_S


def get_local_semaphore() -> asyncio.Semaphore:
    """Return the single process-wide concurrency gate shared by all JARVIS agents."""
    global _LOCAL_SEMAPHORE, _LOCAL_SEMAPHORE_LIMIT
    limit = local_max_concurrent()
    if _LOCAL_SEMAPHORE is None or limit != _LOCAL_SEMAPHORE_LIMIT:
        _LOCAL_SEMAPHORE = asyncio.Semaphore(limit)
        _LOCAL_SEMAPHORE_LIMIT = limit
    return _LOCAL_SEMAPHORE


def classify_with_local_model(
    prompt: str,
    *,
    enabled: bool,
    model_path: str = "",
) -> dict[str, Any] | None:
    del prompt
    if not enabled or not model_path:
        return None
    return None


def measure_local_inference(
    prompt: str,
    *,
    enabled: bool,
    model_path: str = "",
) -> dict[str, Any]:
    started = time.perf_counter()
    rss_before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    result = classify_with_local_model(prompt, enabled=enabled, model_path=model_path)
    rss_after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "enabled": bool(enabled),
        "fallback": result is None,
        "authorizedWrite": False,
        "latencyMs": round((time.perf_counter() - started) * 1000.0, 3),
        "rssBytes": int(rss_after or rss_before or 0),
        "quality": None if result is None else result.get("label"),
    }


async def check_local_health(
    *,
    base_url: str | None = None,
    timeout_s: float = 2.0,
) -> dict[str, Any]:
    """Probe the internal llama-server `/health` endpoint without loading any weights."""
    url = (base_url or local_base_url()).rstrip("/").removesuffix("/v1")
    try:
        async with httpx.AsyncClient(timeout=timeout_s) as client:
            resp = await client.get(f"{url}/health")
            return {
                "healthy": resp.status_code == 200,
                "statusCode": resp.status_code,
                "baseUrl": url,
            }
    except httpx.HTTPError as exc:
        return {
            "healthy": False,
            "error": type(exc).__name__,
            "baseUrl": url,
        }


async def invoke_local_chat(
    *,
    messages: list[dict[str, Any]],
    model_id: str | None = None,
    base_url: str | None = None,
    max_tokens: int = 384,
    temperature: float = 0.0,
    timeout_s: float | None = None,
    expect_json: bool = False,
) -> dict[str, Any] | None:
    """Call the shared local JARVIS Core llama-server with strict queue & timeout bounds.

    Returns None on disabled flag, queue saturation, timeout, HTTP error, or invalid JSON
    so the caller (`llm_router.call_llm`) seamlessly falls back to cloud providers.
    """
    if not local_inference_enabled():
        return None

    sem = get_local_semaphore()
    try:
        await asyncio.wait_for(sem.acquire(), timeout=local_queue_timeout_s())
    except TimeoutError:
        return None

    target_url = f"{(base_url or local_base_url()).rstrip('/')}/chat/completions"
    payload: dict[str, Any] = {
        "model": model_id or local_model_id(),
        "messages": messages,
        "temperature": temperature,
        "max_tokens": min(max_tokens, 512),
        "chat_template_kwargs": {"enable_thinking": False},
    }
    try:
        async with httpx.AsyncClient(timeout=timeout_s or local_timeout_s()) as client:
            resp = await client.post(target_url, json=payload)
            if resp.status_code != 200:
                return None
            data = resp.json()
            choice = (data.get("choices") or [{}])[0] if isinstance(data, dict) else {}
            msg = (choice.get("message") or {}) if isinstance(choice, dict) else {}
            text = str(msg.get("content") or "").strip() if isinstance(msg, dict) else ""
            if not text:
                return None
            if expect_json:
                try:
                    parsed = json.loads(text)
                    if not isinstance(parsed, dict):
                        return None
                except json.JSONDecodeError:
                    return None
            return {
                "text": text,
                "tool_calls": [],
                "authorizedWrite": False,
                "local": True,
            }
    except (httpx.HTTPError, ValueError, TypeError, TimeoutError):
        return None
    finally:
        sem.release()
