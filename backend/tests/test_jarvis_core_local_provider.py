"""Tests for JARVIS Core local llama.cpp provider integration (T11-T20, T24)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import BaseModel, ConfigDict

from app.services import llm_router
from app.services.local_inference import (
    BREAKER_FAILURE_THRESHOLD,
    DEFAULT_LOCAL_BASE_URL,
    check_profile_eligibility,
    get_local_status_snapshot,
    invoke_local_chat,
    is_allowed_internal_url,
    is_breaker_open,
    is_kill_switch_active,
    local_inference_enabled,
    record_local_failure,
    set_kill_switch,
    should_route_canary,
    try_global_local_slot,
)
from tests.fakes import FakeRedis


class _SampleIntent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    schema_version: str
    intent: str


def _write_manifest(
    path: Path,
    *,
    status: str = "active",
    profile: str = "classify",
    cert_status: str = "active",
    schema_hash: str = "schema-hash-0001",
    catalog_hash: str = "catalog-hash-0001",
    valid_until: str | None = None,
) -> Path:
    exp = valid_until or (datetime.now(UTC) + timedelta(days=30)).isoformat()
    payload = {
        "model_id": "jarvis-core-v1",
        "artifact_sha256": "29e43089dde8a08b78e91b8a0323b3058ad63a1208552ae20342001f887709ab",
        "artifact_filename": "JARVIS-Core-v1-Q4_K_M.gguf",
        "status": status,
        "context_window": 2048,
        "valid_until": exp,
        "certified_profiles": [
            {
                "profile": profile,
                "schema_hash": schema_hash,
                "catalog_contract_hash": catalog_hash,
                "status": cert_status,
                "approved_by": "divyesh",
                "valid_until": exp,
            }
        ],
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_local_provider_hidden_when_flag_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
    monkeypatch.delenv("JARVIS_LOCAL_MODE", raising=False)
    assert local_inference_enabled() is False
    assert any(m.provider == "local" and not m.write_safe for m in llm_router.MODEL_CATALOG)


async def test_local_provider_unlocked_only_when_env_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JARVIS_LOCAL_INFERENCE", "1")
    monkeypatch.setenv("JARVIS_LOCAL_BASE_URL", DEFAULT_LOCAL_BASE_URL)
    keys = await llm_router.get_configured_provider_keys(None)
    assert keys.get("local") == "local-internal"

    models, _ = await llm_router.select_candidate_models(
        None,
        FakeRedis(),
        require_write_safe=True,
        isolated_keys={"local": "local-internal"},
    )
    assert all(m.provider != "local" for m in models)


async def test_override_cannot_bypass_unqualified_manifest(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """T12: Even with env ON and provider_override='local', unqualified model gets no traffic."""
    monkeypatch.setenv("JARVIS_LOCAL_INFERENCE", "1")
    monkeypatch.setenv("JARVIS_LOCAL_MODE", "auto")
    monkeypatch.setenv("JARVIS_LOCAL_MANIFEST_PATH", str(tmp_path / "missing.json"))

    models, _ = await llm_router.select_candidate_models(
        None,
        FakeRedis(),
        provider_override="local",
        task_type="classify",
        isolated_keys={"local": "local-internal"},
    )
    assert all(m.provider != "local" for m in models)


async def test_qualified_profile_eligible_and_unqualified_excluded(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """T13/T14/T15: Certified profile passes; expired/mismatched/uncertified fail closed."""
    manifest = _write_manifest(tmp_path / "active-manifest.json", profile="classify")
    monkeypatch.setenv("JARVIS_LOCAL_INFERENCE", "1")
    monkeypatch.setenv("JARVIS_LOCAL_MODE", "auto")
    monkeypatch.setenv("JARVIS_LOCAL_MANIFEST_PATH", str(manifest))

    ok, reason, _ = check_profile_eligibility("classify")
    assert ok is True and reason == "eligible"

    ok_hash, reason_hash, _ = check_profile_eligibility(
        "classify", expected_schema_hash="different-hash-9999"
    )
    assert ok_hash is False and reason_hash == "schema_hash_mismatch"

    ok_other, reason_other, _ = check_profile_eligibility("chat")
    assert ok_other is False and reason_other == "profile_uncertified"

    expired = _write_manifest(
        tmp_path / "expired.json",
        valid_until=(datetime.now(UTC) - timedelta(days=1)).isoformat(),
    )
    ok_exp, reason_exp, _ = check_profile_eligibility("classify", manifest_path=expired)
    assert ok_exp is False and reason_exp == "manifest_expired"

    # Router selects local for certified classify, excludes for require_tools
    models_ok, _ = await llm_router.select_candidate_models(
        None,
        FakeRedis(),
        task_type="classify",
        isolated_keys={"local": "local-internal"},
    )
    assert any(m.provider == "local" for m in models_ok)

    models_tools, _ = await llm_router.select_candidate_models(
        None,
        FakeRedis(),
        task_type="classify",
        require_tools=True,
        isolated_keys={"local": "local-internal"},
    )
    assert all(m.provider != "local" for m in models_tools)


async def test_invoke_local_chat_returns_none_when_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
    res = await invoke_local_chat(messages=[{"role": "user", "content": "hi"}])
    assert res is None


async def test_invoke_local_chat_sends_non_thinking_and_rejects_bad_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T16: Reject invalid JSON, truncated output, and strict contract mismatch."""
    monkeypatch.setenv("JARVIS_LOCAL_INFERENCE", "1")
    captured: dict[str, Any] = {}
    replies = [
        {"choices": [{"message": {"content": "not-json"}, "finish_reason": "stop"}]},
        {
            "choices": [
                {
                    "message": {"content": '{"schema_version":"v2","intent":"ok"}'},
                    "finish_reason": "length",
                }
            ]
        },
        {
            "choices": [
                {
                    "message": {"content": '{"schema_version":"v2","intent":"ok","extra":1}'},
                    "finish_reason": "stop",
                }
            ]
        },
        {
            "choices": [
                {
                    "message": {"content": '{"schema_version":"v2","intent":"ok"}'},
                    "finish_reason": "stop",
                }
            ]
        },
    ]
    idx = 0

    class _FakeResp:
        status_code = 200

        def __init__(self, payload: dict[str, Any]) -> None:
            self._payload = payload

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _FakeClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(self, url: str, json: dict[str, Any]) -> _FakeResp:
            nonlocal idx
            captured["url"] = url
            captured["payload"] = json
            payload = replies[idx]
            idx += 1
            return _FakeResp(payload)

    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)

    assert (
        await invoke_local_chat(messages=[{"role": "user", "content": "hi"}], expect_json=True)
        is None
    )
    assert captured["payload"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert (
        await invoke_local_chat(
            messages=[{"role": "user", "content": "hi"}], contract_model=_SampleIntent
        )
        is None
    )
    assert (
        await invoke_local_chat(
            messages=[{"role": "user", "content": "hi"}], contract_model=_SampleIntent
        )
        is None
    )
    ok = await invoke_local_chat(
        messages=[{"role": "user", "content": "hi"}], contract_model=_SampleIntent
    )
    assert ok is not None and ok["local"] is True and ok["authorizedWrite"] is False


async def test_circuit_breaker_and_kill_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    """T17/T24: Breaker opens on repeated failures; kill switch blocks immediately."""
    redis = FakeRedis()
    for _ in range(BREAKER_FAILURE_THRESHOLD):
        await record_local_failure(redis, "transport_error")
    assert await is_breaker_open(redis) is True

    assert await is_kill_switch_active(redis) is False
    await set_kill_switch(redis, paused=True)
    assert await is_kill_switch_active(redis) is True
    snap = await get_local_status_snapshot(redis)
    assert snap["effectiveState"] == "blocked"
    assert snap["killSwitchPaused"] is True
    await set_kill_switch(redis, paused=False)
    assert await is_kill_switch_active(redis) is False


async def test_global_slot_fails_closed_without_redis_and_blocks_ssrf() -> None:
    """T18/T19: Redis outage fails closed; external URLs rejected."""
    async with try_global_local_slot(None) as (acquired, reason):
        assert acquired is False and reason == "redis_unavailable"

    redis = FakeRedis()
    async with try_global_local_slot(redis) as (ok1, _):
        assert ok1 is True
        async with try_global_local_slot(redis, wait_s=0.05) as (ok2, reason2):
            assert ok2 is False and reason2 == "busy"

    assert is_allowed_internal_url("http://jarvis-core:8080/v1") is True
    assert is_allowed_internal_url("http://127.0.0.1:8080/v1") is True
    assert is_allowed_internal_url("http://evil.example.com:8080/v1") is False


def test_canary_bucketing_deterministic() -> None:
    assert should_route_canary("user-1", percent=0) is False
    assert should_route_canary("user-1", percent=100) is True
    assert should_route_canary("user-1", percent=50) == should_route_canary("user-1", percent=50)
