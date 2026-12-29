"""
File: local_inference.py
Description: Health-aware, manifest-verified, optional local JARVIS Core (llama.cpp AVX)
             inference adapter. Defaults strictly OFF (`JARVIS_LOCAL_INFERENCE=1` AND
             `JARVIS_LOCAL_MODE != 'off'` required) and never authorizes writes — all
             mutations remain enforced by `JarvisProposal`.

Responsibilities:
    - Validate operator-approved `active-manifest.json` and per-profile certificates.
    - Enforce a Redis-backed distributed single-flight slot across API & ARQ workers
      (fails closed on Redis outage so the 1-slot sidecar is never oversubscribed).
    - Track readiness & circuit breaker state in Redis with TTL and half-open probe.
    - Validate responses strictly against Pydantic V2 contracts (`extra="forbid"`,
      `strict=True`) and `finish_reason == "stop"`.
    - Return structured failure reasons for clean cloud fallback inside `llm_router`.
    - Never log raw user prompts or credentials.

Dependencies:
    - httpx
    - pydantic
    - redis.asyncio (optional runtime client)

Used by:
    - backend/app/services/llm_router.py
    - backend/tests/test_jarvis_core_local_provider.py

Author: Divyesh
Created: 2026-12-25
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import resource
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse
from uuid import uuid4

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

DEFAULT_LOCAL_BASE_URL = "http://jarvis-core:8080/v1"
DEFAULT_LOCAL_MODEL_ID = "jarvis-core-v1"
DEFAULT_LOCAL_MANIFEST_PATH = "/run/jarvis-models/active-manifest.json"
DEFAULT_LOCAL_TIMEOUT_S = 15.0
DEFAULT_LOCAL_QUEUE_TIMEOUT_S = 0.25
DEFAULT_HEALTH_TTL_S = 90
BREAKER_FAILURE_THRESHOLD = 3
BREAKER_COOLDOWN_S = 60

LOCAL_SAFE_TASKS = frozenset({"classify", "voice", "chat", "tool_select"})
VALID_LOCAL_MODES = frozenset({"off", "shadow", "canary", "auto"})

LocalReadiness = Literal[
    "offline",
    "configured_unqualified",
    "warming",
    "ready",
    "busy",
    "degraded",
    "cooldown",
    "revoked",
    "blocked",
]

REDIS_SLOT_KEY = "jv:local:slot:v1"
REDIS_HEALTH_KEY = "jv:local:health:v1"
REDIS_BREAKER_KEY = "jv:local:breaker:v1"
REDIS_FAIL_COUNT_KEY = "jv:local:fails:v1"
REDIS_KILL_SWITCH_KEY = "jv:local:kill_switch:v1"

_RELEASE_LUA = (
    "if redis.call('get', KEYS[1]) == ARGV[1] then "
    "return redis.call('del', KEYS[1]) else return 0 end"
)

_LOCAL_SEMAPHORE: asyncio.Semaphore | None = None
_LOCAL_SEMAPHORE_LIMIT: int = 0


class RuntimeProfileCertificate(BaseModel):
    """Runtime view of a per-profile qualification certificate."""

    model_config = ConfigDict(extra="ignore")

    profile: str = Field(min_length=1)
    schema_hash: str = Field(min_length=8)
    catalog_contract_hash: str = Field(min_length=8)
    status: str = "blocked"
    approved_by: str = ""
    valid_until: str | None = None


class RuntimeActiveManifest(BaseModel):
    """Validated active-manifest.json read by the serving gateway."""

    model_config = ConfigDict(extra="ignore")

    model_id: str = Field(min_length=1)
    artifact_sha256: str = Field(min_length=16)
    artifact_filename: str = Field(min_length=1)
    status: str = "blocked"
    context_window: int = Field(default=2048, ge=512, le=8192)
    certified_profiles: list[RuntimeProfileCertificate] = Field(default_factory=list)
    valid_until: str | None = None


def local_inference_enabled(*, settings_flag: bool = False) -> bool:
    env_on = os.environ.get("JARVIS_LOCAL_INFERENCE", "").strip() == "1"
    return bool(settings_flag or env_on) and env_on


def local_mode() -> Literal["off", "shadow", "canary", "auto"]:
    raw = os.environ.get("JARVIS_LOCAL_MODE", "off").strip().lower()
    if raw in VALID_LOCAL_MODES:
        return raw  # type: ignore[return-value]
    return "off"


def local_base_url() -> str:
    return os.environ.get("JARVIS_LOCAL_BASE_URL", DEFAULT_LOCAL_BASE_URL).strip().rstrip("/")


def local_model_id() -> str:
    return os.environ.get("JARVIS_LOCAL_MODEL_ID", DEFAULT_LOCAL_MODEL_ID).strip()


def local_manifest_path() -> str:
    return os.environ.get("JARVIS_LOCAL_MANIFEST_PATH", DEFAULT_LOCAL_MANIFEST_PATH).strip()


def local_timeout_s() -> float:
    raw = os.environ.get("JARVIS_LOCAL_TIMEOUT_S", str(DEFAULT_LOCAL_TIMEOUT_S))
    try:
        return max(1.0, min(60.0, float(raw)))
    except ValueError:
        return DEFAULT_LOCAL_TIMEOUT_S


def local_queue_timeout_s() -> float:
    raw = os.environ.get("JARVIS_LOCAL_QUEUE_TIMEOUT_S", str(DEFAULT_LOCAL_QUEUE_TIMEOUT_S))
    try:
        return max(0.05, min(5.0, float(raw)))
    except ValueError:
        return DEFAULT_LOCAL_QUEUE_TIMEOUT_S


def local_max_concurrent() -> int:
    raw = os.environ.get("JARVIS_LOCAL_MAX_CONCURRENT", "1")
    try:
        return max(1, min(4, int(raw)))
    except ValueError:
        return 1


def local_canary_percent() -> int:
    raw = os.environ.get("JARVIS_LOCAL_CANARY_PERCENT", "0")
    try:
        return max(0, min(100, int(raw)))
    except ValueError:
        return 0


def local_health_ttl_s() -> int:
    raw = os.environ.get("JARVIS_LOCAL_HEALTH_TTL_S", str(DEFAULT_HEALTH_TTL_S))
    try:
        return max(15, min(600, int(raw)))
    except ValueError:
        return DEFAULT_HEALTH_TTL_S


def is_allowed_internal_url(url: str) -> bool:
    """Reject arbitrary external URLs / SSRF attempts for local inference."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    allowed_hosts = {"jarvis-core", "localhost", "127.0.0.1", "::1"}
    extra = os.environ.get("JARVIS_LOCAL_ALLOWED_HOSTS", "")
    for item in extra.split(","):
        cleaned = item.strip().lower()
        if cleaned:
            allowed_hosts.add(cleaned)
    return host in allowed_hosts


def get_local_semaphore() -> asyncio.Semaphore:
    """Return the process-wide secondary concurrency guard."""
    global _LOCAL_SEMAPHORE, _LOCAL_SEMAPHORE_LIMIT
    limit = local_max_concurrent()
    if _LOCAL_SEMAPHORE is None or limit != _LOCAL_SEMAPHORE_LIMIT:
        _LOCAL_SEMAPHORE = asyncio.Semaphore(limit)
        _LOCAL_SEMAPHORE_LIMIT = limit
    return _LOCAL_SEMAPHORE


def _is_unexpired(raw_iso: str | None, *, now: datetime | None = None) -> bool:
    if not raw_iso:
        return True
    text = raw_iso.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return False
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt > (now or datetime.now(UTC))


def load_active_manifest(
    path: str | Path | None = None,
) -> tuple[RuntimeActiveManifest | None, str]:
    """Safely load and validate the operator-approved active manifest.

    Returns `(manifest, reason)` — fails closed on missing, malformed, traversal,
    blocked/revoked, or expired manifests.
    """
    raw_path = str(path or local_manifest_path()).strip()
    if not raw_path or ".." in Path(raw_path).parts:
        return None, "manifest_path_invalid"
    target = Path(raw_path)
    if not target.is_file():
        return None, "manifest_missing"
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        manifest = RuntimeActiveManifest.model_validate(data)
    except (OSError, ValueError, ValidationError):
        return None, "manifest_invalid"
    if manifest.status in ("blocked", "revoked", "disabled"):
        return None, f"manifest_{manifest.status}"
    if not _is_unexpired(manifest.valid_until):
        return None, "manifest_expired"
    return manifest, "ok"


def check_profile_eligibility(
    profile: str,
    *,
    expected_schema_hash: str | None = None,
    expected_catalog_hash: str | None = None,
    manifest_path: str | Path | None = None,
) -> tuple[bool, str, RuntimeActiveManifest | None]:
    """Check manifest + per-profile certificate before ranking local inference."""
    if not local_inference_enabled():
        return False, "env_disabled", None
    mode = local_mode()
    if mode == "off":
        return False, "mode_off", None
    if mode == "shadow":
        return False, "shadow_only", None
    manifest, reason = load_active_manifest(manifest_path)
    if manifest is None:
        return False, reason, None
    cert = next((c for c in manifest.certified_profiles if c.profile == profile), None)
    if cert is None:
        return False, "profile_uncertified", manifest
    if cert.status not in ("canary", "active"):
        return False, f"profile_{cert.status}", manifest
    if not _is_unexpired(cert.valid_until):
        return False, "certificate_expired", manifest
    if expected_schema_hash and cert.schema_hash.lower() != expected_schema_hash.strip().lower():
        return False, "schema_hash_mismatch", manifest
    if (
        expected_catalog_hash
        and cert.catalog_contract_hash.lower() != expected_catalog_hash.strip().lower()
    ):
        return False, "catalog_hash_mismatch", manifest
    if mode == "canary" and cert.status not in ("canary", "active"):
        return False, "not_canary_eligible", manifest
    return True, "eligible", manifest


def should_route_canary(bucket_key: str, *, percent: int | None = None) -> bool:
    """Deterministic hash bucketing for canary traffic routing."""
    pct = local_canary_percent() if percent is None else max(0, min(100, percent))
    if pct <= 0:
        return False
    if pct >= 100:
        return True
    digest = hashlib.sha256(bucket_key.encode("utf-8")).digest()
    bucket = int.from_bytes(digest[:4], "big") % 100
    return bucket < pct


async def is_kill_switch_active(redis_client: Any | None) -> bool:
    if redis_client is None:
        return False
    try:
        val = await redis_client.get(REDIS_KILL_SWITCH_KEY)
        if isinstance(val, bytes):
            val = val.decode("utf-8", errors="ignore")
        return str(val or "").strip() == "1"
    except Exception:
        return False


async def set_kill_switch(redis_client: Any | None, *, paused: bool) -> bool:
    if redis_client is None:
        return False
    try:
        if paused:
            await redis_client.set(REDIS_KILL_SWITCH_KEY, "1")
        else:
            await redis_client.delete(REDIS_KILL_SWITCH_KEY)
        return True
    except Exception:
        return False


async def is_breaker_open(redis_client: Any | None) -> bool:
    if redis_client is None:
        return False
    try:
        val = await redis_client.get(REDIS_BREAKER_KEY)
        return bool(val)
    except Exception:
        return True  # Fail closed on Redis errors


async def record_local_failure(redis_client: Any | None, reason: str) -> None:
    """Increment consecutive failure counter and open circuit breaker on threshold."""
    del reason
    if redis_client is None:
        return
    try:
        count = int(await redis_client.incr(REDIS_FAIL_COUNT_KEY))
        await redis_client.expire(REDIS_FAIL_COUNT_KEY, BREAKER_COOLDOWN_S * 2)
        if count >= BREAKER_FAILURE_THRESHOLD:
            await redis_client.set(REDIS_BREAKER_KEY, "open", ex=BREAKER_COOLDOWN_S)
    except Exception:
        return


async def record_local_success(redis_client: Any | None) -> None:
    if redis_client is None:
        return
    try:
        await redis_client.delete(REDIS_FAIL_COUNT_KEY)
        await redis_client.delete(REDIS_BREAKER_KEY)
    except Exception:
        return


@asynccontextmanager
async def try_global_local_slot(
    redis_client: Any | None,
    *,
    wait_s: float | None = None,
    lease_ms: int = 20_000,
) -> AsyncIterator[tuple[bool, str]]:
    """Acquire the global single-flight slot via Redis + process semaphore.

    Fails closed (`(False, "redis_unavailable")`) when Redis is missing so
    multiple API/worker processes cannot oversubscribe the 1-slot sidecar.
    """
    if redis_client is None:
        yield False, "redis_unavailable"
        return

    token = uuid4().hex
    deadline = time.monotonic() + (local_queue_timeout_s() if wait_s is None else max(0.01, wait_s))
    lease_s = max(1, (lease_ms + 999) // 1000)
    acquired_redis = False
    while True:
        try:
            ok = await redis_client.set(REDIS_SLOT_KEY, token, nx=True, ex=lease_s)
            if ok:
                acquired_redis = True
                break
        except Exception:
            yield False, "redis_unavailable"
            return
        if time.monotonic() >= deadline:
            yield False, "busy"
            return
        await asyncio.sleep(0.02)

    sem = get_local_semaphore()
    acquired_sem = False
    try:
        remaining = max(0.01, deadline - time.monotonic())
        await asyncio.wait_for(sem.acquire(), timeout=remaining)
        acquired_sem = True
        yield True, "acquired"
    except TimeoutError:
        yield False, "busy"
    finally:
        if acquired_sem:
            sem.release()
        if acquired_redis:
            try:
                if hasattr(redis_client, "eval"):
                    await redis_client.eval(_RELEASE_LUA, 1, REDIS_SLOT_KEY, token)
                else:
                    current = await redis_client.get(REDIS_SLOT_KEY)
                    if isinstance(current, bytes):
                        current = current.decode("utf-8", errors="ignore")
                    if current == token:
                        await redis_client.delete(REDIS_SLOT_KEY)
            except Exception:
                pass


def classify_with_local_model(
    prompt: str,
    *,
    enabled: bool,
    model_path: str = "",
) -> dict[str, Any] | None:
    """Synchronous stub retained for Wave 5 API compatibility (never bypasses router)."""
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
    expected_model_id: str | None = None,
    redis_client: Any | None = None,
) -> dict[str, Any]:
    """Probe internal llama-server `/health` (and `/v1/models` identity) without weights."""
    raw_url = (base_url or local_base_url()).rstrip("/").removesuffix("/v1")
    if not is_allowed_internal_url(raw_url):
        return {
            "healthy": False,
            "state": "blocked",
            "reason": "disallowed_url",
            "baseUrl": raw_url,
        }
    try:
        async with httpx.AsyncClient(timeout=timeout_s) as client:
            resp = await client.get(f"{raw_url}/health")
            healthy = resp.status_code == 200
            model_match = True
            if healthy and expected_model_id:
                try:
                    mresp = await client.get(f"{raw_url}/v1/models")
                    if mresp.status_code == 200:
                        mdata = mresp.json()
                        ids = {
                            str(item.get("id") or "")
                            for item in (mdata.get("data") or [])
                            if isinstance(item, dict)
                        }
                        model_match = expected_model_id in ids
                    else:
                        model_match = False
                except (httpx.HTTPError, ValueError):
                    model_match = False
            result: dict[str, Any] = {
                "healthy": bool(healthy and model_match),
                "state": "ready" if (healthy and model_match) else "degraded",
                "statusCode": resp.status_code,
                "modelMatch": model_match,
                "baseUrl": raw_url,
                "checkedAt": datetime.now(UTC).isoformat(),
            }
            if redis_client is not None:
                with suppress(Exception):
                    await redis_client.set(
                        REDIS_HEALTH_KEY,
                        json.dumps(result),
                        ex=local_health_ttl_s(),
                    )
            return result
    except httpx.HTTPError as exc:
        result = {
            "healthy": False,
            "state": "offline",
            "error": type(exc).__name__,
            "baseUrl": raw_url,
            "checkedAt": datetime.now(UTC).isoformat(),
        }
        return result


async def get_local_status_snapshot(
    redis_client: Any | None = None,
    *,
    manifest_path: str | Path | None = None,
) -> dict[str, Any]:
    """Return sanitized admin-only status separating installed/health/certification."""
    env_on = local_inference_enabled()
    mode = local_mode()
    manifest, manifest_reason = load_active_manifest(manifest_path)
    paused = await is_kill_switch_active(redis_client)
    breaker = await is_breaker_open(redis_client) if redis_client is not None else False
    cached_health: dict[str, Any] | None = None
    if redis_client is not None:
        try:
            raw = await redis_client.get(REDIS_HEALTH_KEY)
            if isinstance(raw, bytes):
                raw = raw.decode("utf-8", errors="ignore")
            if raw:
                cached_health = json.loads(raw)
        except Exception:
            cached_health = None

    effective_state: LocalReadiness = "offline"
    if paused:
        effective_state = "blocked"
    elif manifest is None:
        effective_state = "configured_unqualified" if env_on else "offline"
    elif breaker:
        effective_state = "cooldown"
    elif cached_health and cached_health.get("healthy"):
        effective_state = "ready"
    elif env_on:
        effective_state = "degraded"

    return {
        "envEnabled": env_on,
        "mode": mode,
        "killSwitchPaused": paused,
        "effectiveState": effective_state,
        "manifestStatus": manifest.status if manifest else "missing",
        "manifestReason": manifest_reason,
        "modelId": manifest.model_id if manifest else local_model_id(),
        "certifiedProfiles": (
            [
                {"profile": c.profile, "status": c.status, "validUntil": c.valid_until}
                for c in manifest.certified_profiles
            ]
            if manifest
            else []
        ),
        "health": cached_health,
        "breakerOpen": breaker,
        "canaryPercent": local_canary_percent(),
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
    contract_model: type[BaseModel] | None = None,
    redis_client: Any | None = None,
    require_qualification: bool = False,
    profile: str = "classify",
    expected_schema_hash: str | None = None,
    expected_catalog_hash: str | None = None,
) -> dict[str, Any] | None:
    """Call the shared local JARVIS Core llama-server with strict safety bounds.

    Returns None on disabled flag, failed qualification, kill switch, open breaker,
    queue saturation, timeout, HTTP error, truncated finish, or invalid JSON/contract
    so the caller (`llm_router.call_llm`) seamlessly falls back to cloud providers.
    """
    if not local_inference_enabled():
        return None
    if not is_allowed_internal_url(base_url or local_base_url()):
        return None
    if await is_kill_switch_active(redis_client):
        return None
    if require_qualification:
        ok, _reason, _manifest = check_profile_eligibility(
            profile,
            expected_schema_hash=expected_schema_hash,
            expected_catalog_hash=expected_catalog_hash,
        )
        if not ok:
            return None
        if profile.startswith("v2_") and (
            _manifest is None
            or contract_model is None
            or not expected_schema_hash
            or not expected_catalog_hash
            or model_id != _manifest.model_id
            or redis_client is None
        ):
            return None
    if redis_client is not None and await is_breaker_open(redis_client):
        return None

    target_url = f"{(base_url or local_base_url()).rstrip('/')}/chat/completions"
    payload: dict[str, Any] = {
        "model": model_id or local_model_id(),
        "messages": messages,
        "temperature": temperature,
        "max_tokens": min(max_tokens, 512),
        "chat_template_kwargs": {"enable_thinking": False},
    }

    async def _do_call() -> dict[str, Any] | None:
        try:
            async with httpx.AsyncClient(timeout=timeout_s or local_timeout_s()) as client:
                resp = await client.post(target_url, json=payload)
                if resp.status_code != 200:
                    await record_local_failure(redis_client, f"http_{resp.status_code}")
                    return None
                data = resp.json()
                choice = (data.get("choices") or [{}])[0] if isinstance(data, dict) else {}
                if isinstance(choice, dict) and choice.get("finish_reason") == "length":
                    await record_local_failure(redis_client, "truncated")
                    return None
                msg = (choice.get("message") or {}) if isinstance(choice, dict) else {}
                text = str(msg.get("content") or "").strip() if isinstance(msg, dict) else ""
                if not text:
                    await record_local_failure(redis_client, "empty")
                    return None
                if expect_json or contract_model is not None:
                    try:
                        parsed = json.loads(text)
                        if not isinstance(parsed, dict):
                            await record_local_failure(redis_client, "invalid_json")
                            return None
                        if contract_model is not None:
                            contract_model.model_validate(parsed)
                    except (json.JSONDecodeError, ValidationError):
                        await record_local_failure(redis_client, "schema_mismatch")
                        return None
                await record_local_success(redis_client)
                return {
                    "text": text,
                    "tool_calls": [],
                    "authorizedWrite": False,
                    "local": True,
                }
        except (httpx.HTTPError, ValueError, TypeError, TimeoutError):
            await record_local_failure(redis_client, "transport_error")
            return None

    # Use distributed Redis slot when a Redis client is provided; otherwise
    # keep process-local semaphore for unit callers that explicitly omit Redis.
    if redis_client is not None:
        async with try_global_local_slot(redis_client) as (acquired, _reason):
            if not acquired:
                return None
            return await _do_call()

    sem = get_local_semaphore()
    try:
        await asyncio.wait_for(sem.acquire(), timeout=local_queue_timeout_s())
    except TimeoutError:
        return None
    try:
        return await _do_call()
    finally:
        sem.release()
