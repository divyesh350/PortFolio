"""Regression coverage for free policy, cooldown and streaming failover."""

from unittest.mock import AsyncMock

import httpx
import pytest

from app.services import llm_router
from app.services.voice.providers.cartesia import CartesiaVoiceProvider
from app.services.voice.service import VoiceService
from app.services.voice.types import FallbackConfig, TTSRequest, VoiceProviderConfig
from tests.fakes import FakeRedis


@pytest.mark.asyncio
async def test_free_policy_rejects_paid_override_and_mistral(monkeypatch):
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(
            return_value={
                "gemini": "fake",
                "mistral": "fake",
                "openai": "fake",
                "openrouter": "fake",
            }
        ),
    )
    models, _ = await llm_router.select_candidate_models(
        None, FakeRedis(), provider_override="openai", model_override="gpt-4o"
    )
    assert models and all(m.tier == "free" for m in models)
    assert all(m.provider not in {"mistral", "openai"} for m in models)


@pytest.mark.asyncio
async def test_429_switches_provider_and_records_retry_after(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"gemini": "fake", "groq": "fake", "mistral": "fake"}),
    )
    attempted = []

    async def fail(**kwargs):
        attempted.append("gemini")
        resp = httpx.Response(
            429,
            headers={"Retry-After": "360"},
            request=httpx.Request("POST", "https://example.com"),
        )
        resp.raise_for_status()

    async def success(**kwargs):
        attempted.append("groq")
        return {"text": "Done", "tool_calls": []}

    monkeypatch.setattr(llm_router, "_invoke_gemini", fail)
    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", success)
    redis = FakeRedis()
    result = await llm_router.call_llm(None, redis, system_prompt="System", user_prompt="Hello")
    assert result["provider"] == "groq"
    assert attempted == ["gemini", "groq"]
    assert await redis.get("jarvis:llm:cooldown:gemini:gemini-helium")
    assert (
        llm_router._retry_delay(httpx.Response(429, headers={"Retry-After": "360"}), default=120)
        == 360
    )


@pytest.mark.asyncio
async def test_partial_stream_is_not_replayed(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"gemini": "fake", "groq": "fake"}),
    )

    async def broken(**kwargs):
        await kwargs["on_token"]("Partial answer")
        raise httpx.ReadTimeout("stream ended")

    backup = AsyncMock(return_value={"text": "Duplicate"})
    monkeypatch.setattr(llm_router, "_invoke_gemini", broken)
    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", backup)
    result = await llm_router.call_llm(
        None, FakeRedis(), system_prompt="System", user_prompt="Hello", on_token=AsyncMock()
    )
    assert result["text"] == "Partial answer"
    assert result["incomplete"] is True
    backup.assert_not_awaited()


@pytest.mark.asyncio
async def test_free_policy_forces_fish_s2_1_pro_free(monkeypatch):
    from types import SimpleNamespace

    from app.services.voice.providers.fish_audio import FishAudioProvider

    provider = FishAudioProvider(
        VoiceProviderConfig(
            name="fish-audio",
            api_key="fake",
            default_model="s3-pro",
            models=["s3-pro", "s2.1-pro-free"],
            priority=1,
            enabled=True,
        )
    )
    from app.services.voice.types import VoiceInfo

    monkeypatch.setattr(
        provider,
        "list_voices",
        AsyncMock(
            return_value=[
                VoiceInfo(
                    id="fish-female",
                    name="Fish",
                    provider="fish-audio",
                    gender="female",
                )
            ]
        ),
    )
    scoped = await VoiceService(None, FakeRedis())._scoped_tts_request(  # type: ignore[arg-type]
        provider,
        TTSRequest(text="Hello", model="s3-pro-free"),
        SimpleNamespace(
            llmRotationPolicy="free_first_best",
            modelPreferences={},
            activeVoiceProvider=None,
            activeVoiceId="",
        ),
    )
    assert scoped.model == "s2.1-pro-free"


def test_voice_policy_requires_confirmation_for_metered_tts(monkeypatch):
    monkeypatch.delenv("JARVIS_CONFIRMED_FREE_TTS", raising=False)
    result = VoiceService._cost_safe_fallback(FallbackConfig(), None)
    assert {"cartesia", "murf", "elevenlabs", "openai", "azure", "google"} <= set(
        result.excluded_providers
    )
    monkeypatch.setenv("JARVIS_CONFIRMED_FREE_TTS", "cartesia,openai")
    result = VoiceService._cost_safe_fallback(FallbackConfig(), None)
    assert "cartesia" not in result.excluded_providers
    assert "openai" in result.excluded_providers


@pytest.mark.asyncio
async def test_cartesia_mp3_request(monkeypatch):
    def handle(req):
        import json

        payload = json.loads(req.content)
        assert payload["model_id"] == "sonic-3.6"
        assert payload["output_format"]["container"] == "mp3"
        assert req.headers["Cartesia-Version"] == "2026-08-14"
        return httpx.Response(200, content=b"mp3")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle), trust_env=False) as client:
        monkeypatch.setattr("app.services.voice.providers.cartesia.get_http_client", lambda: client)
        provider = CartesiaVoiceProvider(
            VoiceProviderConfig(
                name="cartesia",
                api_key="fake",
                default_model="sonic-3.6",
                default_voice_id="test",
                priority=1,
                enabled=True,
            )
        )
        result = await provider.synthesize(TTSRequest(text="Hello"))
        assert result.audio == b"mp3"
        assert result.content_type == "audio/mpeg"


@pytest.mark.asyncio
async def test_helium_preferences_and_fallback(monkeypatch):
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"gemini": "fake", "groq": "fake"}),
    )
    redis = FakeRedis()
    for agent in (
        "auto",
        "strategy",
        "research",
        "browser",
        "skills",
        "obsidian",
        "coding",
        "jobs",
        "memory",
    ):
        models, _ = await llm_router.select_candidate_models(
            None, redis, agent_id=agent, require_streaming=True
        )
        assert models[0].model_id == "gemini-helium"
        assert models[0].tier == "free"
        assert models[1].provider == "groq"
    voice, _ = await llm_router.select_candidate_models(None, redis, agent_id="voice")
    assert voice[0].model_id == "openai/gpt-oss-20b"
    tools, _ = await llm_router.select_candidate_models(None, redis, require_tools=True)
    assert tools and all(m.model_id != "gemini-helium" for m in tools)
    await llm_router._mark_cooldown(redis, "gemini", "gemini-helium")
    fallback, _ = await llm_router.select_candidate_models(None, redis)
    assert fallback[0].model_id == "gemini-4-hydrogen"


def test_groq_request_window_is_capped_to_free_tier_tpm():
    groq = next(m for m in llm_router.MODEL_CATALOG if m.provider == "groq")
    gemini = next(m for m in llm_router.MODEL_CATALOG if m.provider == "gemini")
    assert groq.context_window > llm_router.GROQ_FREE_REQUEST_TOKEN_CAP
    assert llm_router.request_window_for_spec(groq) == llm_router.GROQ_FREE_REQUEST_TOKEN_CAP
    assert llm_router.request_window_for_spec(gemini) == gemini.context_window
    assert llm_router.output_headroom_for_spec(groq, has_tools=False, max_tokens=1600) >= 1600


def test_groq_assembly_stays_under_free_tier_request_cap():
    from app.services.neural.context_assembler import (
        ContextInputs,
        assemble_turn_context,
        estimate_tokens,
    )

    groq = next(m for m in llm_router.MODEL_CATALOG if m.provider == "groq")
    facts = [
        {
            "subjectKey": f"fact.{i}",
            "content": ("Private memory detail about calendar and goals. " * 40),
        }
        for i in range(40)
    ]
    history = [
        {
            "id": f"h{i}",
            "role": "user" if i % 2 == 0 else "assistant",
            "content": "Earlier turn " * 80,
        }
        for i in range(12)
    ]
    assembled = assemble_turn_context(
        ContextInputs(
            base_persona="You are JARVIS, a personal assistant.",
            static_rules="Answer directly.",
            user_prompt="What is 2 + 2?",
            structured_facts=facts,
            history_rows=history,
        ),
        context_window=llm_router.request_window_for_spec(groq),
        output_headroom=llm_router.output_headroom_for_spec(groq, has_tools=False, max_tokens=1600),
    )
    total = (
        estimate_tokens(assembled.system_prompt)
        + estimate_tokens(assembled.user_prompt)
        + sum(estimate_tokens(item["content"]) for item in assembled.history)
        + 1600
    )
    assert assembled.budget["contextWindow"] == llm_router.GROQ_FREE_REQUEST_TOKEN_CAP
    assert total <= llm_router.GROQ_FREE_REQUEST_TOKEN_CAP


@pytest.mark.asyncio
async def test_groq_413_retries_smaller_prompt_without_cooldown(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "groq")
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"groq": "fake"}),
    )
    windows: list[int] = []

    def builder(spec):
        windows.append(spec.context_window)
        return "System", f"Hello window={spec.context_window}", []

    calls = {"n": 0}

    async def groq_invoke(**kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            resp = httpx.Response(
                413,
                request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
                json={"error": {"message": "Request too large for model"}},
            )
            resp.raise_for_status()
        return {"text": "4", "tool_calls": []}

    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", groq_invoke)
    redis = FakeRedis()
    result = await llm_router.call_llm(
        None,
        redis,
        system_prompt="System",
        user_prompt="What is 2 + 2?",
        context_builder=builder,
    )
    assert result["text"] == "4"
    assert result["provider"] == "groq"
    assert calls["n"] == 2
    assert windows[0] == llm_router.GROQ_FREE_REQUEST_TOKEN_CAP
    assert windows[1] == llm_router.GROQ_413_RETRY_WINDOW
    groq = next(m for m in llm_router.MODEL_CATALOG if m.provider == "groq")
    assert await redis.get(f"jarvis:llm:cooldown:groq:{groq.model_id}") is None
    assert await redis.get("jarvis:llm:cooldown:groq:*") is None


@pytest.mark.asyncio
async def test_unavailable_result_includes_last_http_status(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "groq")
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"groq": "fake"}),
    )

    async def fail(**kwargs):
        resp = httpx.Response(
            429,
            request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
            json={"error": {"message": "Rate limit reached"}},
        )
        resp.raise_for_status()

    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", fail)
    result = await llm_router.call_llm(None, FakeRedis(), system_prompt="System", user_prompt="Hi")
    assert result["providerUnavailable"] is True
    assert result["unavailableReason"] == "all_providers_failed"
    assert result["lastHttpStatus"] == 429


@pytest.mark.asyncio
async def test_nvidia_attempt_uses_longer_timeout(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "nvidia")
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"nvidia": "fake"}),
    )
    seen: dict[str, float] = {}

    async def nvidia_invoke(**kwargs):
        seen["timeout"] = float(kwargs.get("timeout_s") or 0)
        return {"text": "ok", "tool_calls": []}

    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", nvidia_invoke)
    result = await llm_router.call_llm(None, FakeRedis(), system_prompt="System", user_prompt="Hi")
    assert result["text"] == "ok"
    assert seen["timeout"] > 8.0


def test_unavailable_fallback_copy_is_reason_specific():
    from app.services.neural.replies import _build_deterministic_reply

    keys_reply = _build_deterministic_reply(
        "JARVIS",
        "Hi",
        ["ops"],
        {},
        unavailable_reason="no_eligible_models",
    )
    assert "check provider keys" in keys_reply.lower()

    auth_reply = _build_deterministic_reply(
        "JARVIS",
        "Hi",
        ["ops"],
        {},
        unavailable_reason="all_providers_failed",
        last_http_status=401,
    )
    assert "check provider keys" in auth_reply.lower()

    too_large = _build_deterministic_reply(
        "JARVIS",
        "Hi",
        ["ops"],
        {},
        unavailable_reason="all_providers_failed",
        last_http_status=413,
    )
    assert "too large" in too_large.lower()
    assert "check provider keys" not in too_large.lower()

    limited = _build_deterministic_reply(
        "JARVIS",
        "Hi",
        ["ops"],
        {},
        unavailable_reason="all_providers_failed",
        last_http_status=429,
    )
    assert "rate-limited" in limited.lower()
    assert "check provider keys" not in limited.lower()
