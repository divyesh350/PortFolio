"""Tests for JARVIS Core local llama.cpp provider integration in llm_router & local_inference."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.services import llm_router
from app.services.local_inference import (
    DEFAULT_LOCAL_BASE_URL,
    invoke_local_chat,
    local_inference_enabled,
)
from tests.fakes import FakeRedis


def test_local_provider_hidden_when_flag_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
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


async def test_invoke_local_chat_returns_none_when_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
    res = await invoke_local_chat(messages=[{"role": "user", "content": "hi"}])
    assert res is None


async def test_invoke_local_chat_sends_non_thinking_and_rejects_bad_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("JARVIS_LOCAL_INFERENCE", "1")
    captured: dict[str, Any] = {}

    class _FakeResp:
        status_code = 200

        def json(self) -> dict[str, Any]:
            return {"choices": [{"message": {"content": "not-json"}}]}

    class _FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _FakeClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(self, url: str, json: dict[str, Any]) -> _FakeResp:
            captured["url"] = url
            captured["payload"] = json
            return _FakeResp()

    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)
    res = await invoke_local_chat(
        messages=[{"role": "user", "content": "hi"}],
        expect_json=True,
    )
    assert res is None  # Invalid JSON cleanly falls back
    assert captured["payload"]["chat_template_kwargs"] == {"enable_thinking": False}
