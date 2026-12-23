"""Tests for unified VoiceProvider abstraction layer, DB-first secrets, Murf caps, and fallback."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import Experience, Project, SkillGroup
from app.db.models.jarvis import JarvisProposal, JarvisSettings, ProviderSecret
from app.db.session import get_db_session
from app.main import create_app
from app.services.secrets import resolve_secret, upsert_secret
from app.services.voice.base import BaseVoiceProvider
from app.services.voice.providers import MurfVoiceProvider
from app.services.voice.registry import VoiceProviderRegistry
from app.services.voice.service import VoiceService
from app.services.voice.stt import STTService
from app.services.voice.types import (
    DEFAULT_LIVE_CALL,
    FallbackConfig,
    RealtimeTokenResponse,
    STTRequest,
    STTResponse,
    TTSRequest,
    TTSResponse,
    VoiceProviderConfig,
    VoiceProviderError,
    merge_live_call_config,
)
from tests.fakes import TEST_SECRET, FakeRedis, FakeResult


class _InMemVoiceSession:
    """Lightweight async session double supporting ProviderSecret and JarvisSettings queries."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.added: list[Any] = []

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj
        return None

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if not col_desc:
            return FakeResult(scalar=None, scalars_list=[])
        entity = col_desc[0].get("entity")
        items = list(self.rows.get(entity, []))

        if entity is ProviderSecret:
            where = getattr(stmt, "_where_criteria", ())
            target_key: str | None = None
            for crit in where:
                right = getattr(crit, "right", None)
                val = getattr(right, "value", None)
                if isinstance(val, str):
                    target_key = val
                    break
            if target_key is not None:
                items = [r for r in items if r.keyName == target_key and r.isActive]

        return FakeResult(scalar=items[0] if items else None, scalars_list=items)


class _StubProvider(BaseVoiceProvider):
    """Test double provider returning bytes or raising a configured VoiceProviderError."""

    def __init__(
        self,
        name: str,
        priority: int,
        *,
        fail_with: VoiceProviderError | None = None,
        audio: bytes = b"mp3-bytes",
        supports_agents: bool = False,
    ) -> None:
        super().__init__(
            VoiceProviderConfig(
                name=name,
                priority=priority,
                enabled=True,
                api_key="test-key",
                supports_streaming=True,
                supports_voice_agents=supports_agents,
            )
        )
        self.fail_with = fail_with
        self.audio = audio
        self.calls = 0

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        del request
        self.calls += 1
        if self.fail_with is not None:
            raise self.fail_with
        return TTSResponse(
            audio=self.audio,
            provider=self.name,
            model="stub",
            voice_id="stub-voice",
            latency_ms=10,
        )


async def test_db_vault_secrets_without_env_vars(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    for env_key in (
        "FISH_API_KEY_TTS",
        "FISH_API_KEY_AGENTS",
        "MURF_API_KEY",
        "ELEVENLABS_API_KEY",
        "AZURE_SPEECH_KEY",
        "AZURE_SPEECH_REGION",
        "GOOGLE_TTS_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    from app.core.utils import account_context

    db = _InMemVoiceSession()
    with account_context("default", "default"):
        await upsert_secret(db, "fish_audio_tts", "fish_db_key_1111")  # type: ignore[arg-type]
        await upsert_secret(db, "murf", "murf_db_key_2222")  # type: ignore[arg-type]
        await upsert_secret(db, "elevenlabs", "el_db_key_3333")  # type: ignore[arg-type]
        await upsert_secret(db, "azure_speech", "az_db_key_4444")  # type: ignore[arg-type]
        await upsert_secret(db, "azure_speech_region", "westeurope")  # type: ignore[arg-type]

    assert await resolve_secret(db, "fish_audio_tts") == "fish_db_key_1111"  # type: ignore[arg-type]
    assert await resolve_secret(db, "murf") == "murf_db_key_2222"  # type: ignore[arg-type]
    assert await resolve_secret(db, "elevenlabs") == "el_db_key_3333"  # type: ignore[arg-type]
    assert await resolve_secret(db, "azure_speech") == "az_db_key_4444"  # type: ignore[arg-type]
    assert await resolve_secret(db, "azure_speech_region") == "westeurope"  # type: ignore[arg-type]

    import httpx

    async def fake_send(self, req, **kwargs):
        return httpx.Response(200, json={}, request=req)

    monkeypatch.setattr(httpx.AsyncClient, "send", fake_send)
    svc = VoiceService(db, FakeRedis())  # type: ignore[arg-type]
    health = await svc.health_check_all()
    assert health["providers"]["fish-audio"]["configured"] is True
    assert health["providers"]["fish-audio"]["secret_source"] == "db"
    assert health["providers"]["murf"]["configured"] is True
    assert health["providers"]["murf"]["secret_source"] == "db"
    assert health["providers"]["edge-tts"]["healthy"] is True


async def test_registry_fallback_on_rate_limit_and_quota() -> None:
    redis = FakeRedis()
    registry = VoiceProviderRegistry(redis_client=redis)  # type: ignore[arg-type]
    p1 = _StubProvider(
        "fish-audio",
        1,
        fail_with=VoiceProviderError(
            "429", provider="fish-audio", status_code=429, rate_limited=True
        ),
    )
    p2 = _StubProvider(
        "murf",
        2,
        fail_with=VoiceProviderError("402", provider="murf", status_code=402, quota_exceeded=True),
    )
    p3 = _StubProvider("elevenlabs", 3, audio=b"elevenlabs-audio")

    registry.register_provider(p1)
    registry.register_provider(p2)
    registry.register_provider(p3)

    res, fb_count = await registry.execute_with_fallback(
        lambda p: p.synthesize(TTSRequest(text="Hello JARVIS")),
        fallback_config=FallbackConfig(),
    )
    assert res.provider == "elevenlabs"
    assert res.audio == b"elevenlabs-audio"
    assert fb_count == 2
    assert p1.calls == 1
    assert p2.calls == 1
    assert p3.calls == 1

    # Circuit breaker opened for rate-limited p1, so next call skips straight to p3
    res2, fb2 = await registry.execute_with_fallback(
        lambda p: p.synthesize(TTSRequest(text="Second call")),
        fallback_config=FallbackConfig(),
    )
    assert res2.provider == "elevenlabs"
    assert fb2 == 0


async def test_registry_does_not_fallback_on_auth_error() -> None:
    registry = VoiceProviderRegistry()
    p1 = _StubProvider(
        "fish-audio",
        1,
        fail_with=VoiceProviderError(
            "401",
            provider="fish-audio",
            status_code=401,
            retryable=False,
            authentication_error=True,
        ),
    )
    p2 = _StubProvider("murf", 2)
    registry.register_provider(p1)
    registry.register_provider(p2)

    with pytest.raises(VoiceProviderError) as exc_info:
        await registry.execute_with_fallback(
            lambda p: p.synthesize(TTSRequest(text="Auth failure")),
            fallback_config=FallbackConfig(authentication_error=False),
        )
    assert exc_info.value.status_code == 401
    assert p2.calls == 0


def test_murf_voice_id_guard_rejects_edge_neural_ids() -> None:
    from app.services.voice.providers.murf import _resolve_murf_voice_id

    assert _resolve_murf_voice_id("en-US-ChristopherNeural", "en-US-ken") == "en-US-ken"
    assert _resolve_murf_voice_id("en-US-ken", "en-US-ken") == "en-US-ken"


async def test_murf_monthly_cap_and_live_call_reservation() -> None:
    murf = MurfVoiceProvider(
        VoiceProviderConfig(
            name="murf",
            priority=2,
            enabled=True,
            api_key="murf_key",
            extra={
                "monthly_char_cap": 100,
                "monthly_chars_used": 95,
                "reserve_for_live_call": False,
            },
        )
    )
    with pytest.raises(VoiceProviderError) as cap_err:
        await murf.synthesize(TTSRequest(text="More than 5 characters"))
    assert cap_err.value.quota_exceeded is True

    murf_reserved = MurfVoiceProvider(
        VoiceProviderConfig(
            name="murf",
            priority=2,
            enabled=True,
            api_key="murf_key",
            extra={
                "monthly_char_cap": 100000,
                "monthly_chars_used": 0,
                "reserve_for_live_call": True,
            },
        )
    )
    with pytest.raises(VoiceProviderError) as live_err:
        await murf_reserved.synthesize(TTSRequest(text="Standard turn", is_live_call=False))
    assert live_err.value.quota_exceeded is True


async def test_voice_service_caches_in_redis_and_tracks_usage(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    redis = FakeRedis()
    svc = VoiceService(db, redis)  # type: ignore[arg-type]

    synth_calls = 0

    async def fake_edge_synthesize(self: Any, request: TTSRequest) -> TTSResponse:
        nonlocal synth_calls
        del self, request
        synth_calls += 1
        return TTSResponse(
            audio=b"ID3-mock-mp3",
            provider="edge-tts",
            model="edge",
            voice_id="en-US-ChristopherNeural",
            latency_ms=12,
        )

    monkeypatch.setattr(
        "app.services.voice.providers.edge.EdgeTTSProvider.synthesize",
        fake_edge_synthesize,
    )

    first = await svc.synthesize(TTSRequest(text="Hello portfolio"))
    second = await svc.synthesize(TTSRequest(text="Hello portfolio"))
    assert first.audio == b"ID3-mock-mp3"
    assert first.cached is False
    assert second.cached is True
    assert synth_calls == 1

    usage = await svc.get_usage_stats()
    assert usage["providers"]["edge-tts"]["requestsMonth"] == 1


def test_unified_voice_http_routes(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    app = create_app()
    app.state.redis = FakeRedis()
    app.dependency_overrides[require_admin] = lambda: AdminSessionPayload(
        sub="admin", email="admin@example.com", name="Admin", role="admin", sid="sid-1"
    )

    async def _override_db() -> Any:
        yield db

    app.dependency_overrides[get_db_session] = _override_db

    async def fake_edge(self: Any, request: TTSRequest) -> TTSResponse:
        del self, request
        return TTSResponse(
            audio=b"mock-audio",
            provider="edge-tts",
            model="edge",
            voice_id="en-US-ChristopherNeural",
            latency_ms=9,
        )

    monkeypatch.setattr(
        "app.services.voice.providers.edge.EdgeTTSProvider.synthesize",
        fake_edge,
    )

    client = TestClient(app)
    tts_res = client.post("/api/voice/tts", json={"text": "Hello test"})
    assert tts_res.status_code == 200
    assert tts_res.headers["x-voice-provider"] == "edge-tts"
    assert tts_res.content == b"mock-audio"

    legacy_res = client.post("/api/jarvis/voice/speak", json={"text": "Legacy route"})
    assert legacy_res.status_code == 200
    assert legacy_res.headers["x-voice-engine"].startswith("edge-tts:")

    health_res = client.get("/api/voice/health")
    assert health_res.status_code == 200
    assert "murf" in health_res.json()["providers"]
    assert "fish-audio" in health_res.json()["providers"]

    usage_res = client.get("/api/voice/usage")
    assert usage_res.status_code == 200
    assert usage_res.json()["providers"]["edge-tts"]["requestsMonth"] >= 1

    recruiter_res = client.post("/api/recruiter/voice-session", json={"username": "divyesh"})
    assert recruiter_res.status_code == 200
    assert recruiter_res.json()["mode"] in ("voice-agent", "unified-tts")

    rt_res = client.get("/api/voice/realtime/token")
    assert rt_res.status_code == 200
    assert rt_res.json()["websocketUrl"] == "/api/voice/realtime/ws"

    fb_get = client.get("/api/voice/fallback-config")
    assert fb_get.status_code == 200
    assert "sttOrder" in fb_get.json()


async def test_stt_fallback_from_elevenlabs_scribe_to_groq(monkeypatch: Any) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    db.rows[JarvisSettings][0].modelPreferences = {  # type: ignore[index]
        "voice": {"speechLocale": "en-IN", "sttOrder": ["elevenlabs", "groq"]},
    }
    await upsert_secret(db, "elevenlabs", "el_stt_key_1234")  # type: ignore[arg-type]
    await upsert_secret(db, "groq", "gsk_stt_key_5678")  # type: ignore[arg-type]

    async def fail_scribe(self: Any, request: STTRequest, *, model: str = "scribe_v2") -> Any:
        del self, request, model
        raise VoiceProviderError("429", provider="elevenlabs", status_code=429, rate_limited=True)

    async def ok_groq(
        self: Any,
        api_key: str,
        request: STTRequest,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> STTResponse:
        del self, api_key, request, language, prompt
        return STTResponse(
            text="Transcribed via Groq fallback",
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=15,
        )

    monkeypatch.setattr(
        "app.services.voice.providers.elevenlabs.ElevenLabsProvider.transcribe_audio",
        fail_scribe,
    )
    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_groq", ok_groq)

    stt = STTService(db, FakeRedis())  # type: ignore[arg-type]
    res = await stt.transcribe(STTRequest(audio_bytes=b"webm-audio"))
    assert res.provider == "groq"
    assert res.fallback_count == 1
    assert res.text == "Transcribed via Groq fallback"


async def test_elevenlabs_realtime_token_and_live_call_tools(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            Project: [
                Project(
                    id="p1",
                    slug="jarvis-os",
                    title="JARVIS OS",
                    summary="Multi-agent AI platform",
                    techStack=["FastAPI", "Next.js"],
                    isPublished=True,
                )
            ],
            Experience: [],
            SkillGroup: [],
        }
    )
    await upsert_secret(db, "elevenlabs", "el_live_key_9999")  # type: ignore[arg-type]
    await upsert_secret(db, "elevenlabs_agent_id", "agent_test_123")  # type: ignore[arg-type]

    async def fake_mint_token(self: Any, *, agent_id: str | None = None) -> RealtimeTokenResponse:
        del self
        return RealtimeTokenResponse(
            provider="elevenlabs",
            mode="eleven-convai",
            websocket_url="wss://api.elevenlabs.io/v1/convai/conversation?signed=1",
            token="wss://api.elevenlabs.io/v1/convai/conversation?signed=1",
            agent_id=agent_id or "agent_test_123",
            expires_at="2026-12-15T23:00:00Z",
            stt_token="scribe_single_use_tok",
            stt_websocket_url="wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=scribe_single_use_tok",
        )

    monkeypatch.setattr(
        "app.services.voice.providers.elevenlabs.ElevenLabsProvider.mint_realtime_token",
        fake_mint_token,
    )

    svc = VoiceService(db, FakeRedis())  # type: ignore[arg-type]
    tok = await svc.mint_realtime_token(provider="elevenlabs")
    assert tok["provider"] == "elevenlabs"
    assert tok["mode"] == "eleven-convai"
    assert tok["agentId"] == "agent_test_123"
    assert tok["sttToken"] == "scribe_single_use_tok"

    # Read-only portfolio search executes immediately
    search_res = await svc.execute_live_tool_call("search_portfolio", {"query": "jarvis"})
    assert search_res["ok"] is True
    assert len(search_res["projects"]) == 1

    # Write/email action is gated via JarvisProposal approval
    prop_res = await svc.execute_live_tool_call(
        "send_resume", {"email": "recruiter@example.com", "format": "pdf"}
    )
    assert prop_res["ok"] is True
    assert prop_res["approvalRequired"] is True
    assert len(db.rows.get(JarvisProposal, [])) == 1


def test_auto_discover_and_provision_agent_ids_on_secret_save(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    app = create_app()
    app.state.redis = FakeRedis()
    app.dependency_overrides[require_admin] = lambda: AdminSessionPayload(
        sub="admin", email="admin@example.com", name="Admin", role="admin", sid="sid-1"
    )

    async def _override_db() -> Any:
        yield db

    app.dependency_overrides[get_db_session] = _override_db

    async def fake_el_list(self: Any) -> list[dict[str, Any]]:
        del self
        return [
            {"agent_id": "agent_other", "name": "Support"},
            {"agent_id": "agent_el_found", "name": "JARVIS Recruiter"},
        ]

    async def fake_fish_list(self: Any) -> list[dict[str, Any]]:
        del self
        return []

    async def fake_catalog(self):
        from app.services.voice.types import VoiceInfo

        return [VoiceInfo(id="female-voice", name="Test", provider="fish-audio", gender="female")]

    monkeypatch.setattr(
        "app.services.voice.providers.fish_audio.FishAudioProvider.list_voices", fake_catalog
    )

    async def fake_fish_create(self: Any, config: Any) -> str:
        assert config.voice_id == "female-voice"
        del self, config
        return "agt_fish_created"

    monkeypatch.setattr(
        "app.services.voice.providers.elevenlabs.ElevenLabsProvider.list_voice_agents",
        fake_el_list,
    )
    monkeypatch.setattr(
        "app.services.voice.providers.fish_audio.FishAudioProvider.list_voice_agents",
        fake_fish_list,
    )
    monkeypatch.setattr(
        "app.services.voice.providers.fish_audio.FishAudioProvider.create_voice_agent",
        fake_fish_create,
    )

    client = TestClient(app)

    # Saving ElevenLabs key auto-discovers matching existing Agent ID
    el_res = client.put("/api/settings/secrets/elevenlabs", json={"value": "el_key_auto_1"})
    assert el_res.status_code == 200
    el_auto = el_res.json()["autoConfiguredAgent"]
    assert el_auto["ok"] is True
    assert el_auto["action"] == "discovered"
    assert el_auto["agentId"] == "agent_el_found"

    # Saving Fish Audio key auto-creates & saves Agent ID when none exists yet
    fish_res = client.put(
        "/api/settings/secrets/fish_audio_agents", json={"value": "fish_key_auto_2"}
    )
    assert fish_res.status_code == 200
    fish_auto = fish_res.json()["autoConfiguredAgent"]
    assert fish_auto["ok"] is True
    assert fish_auto["action"] == "created"
    assert fish_auto["agentId"] == "agt_fish_created"

    # Explicit sync endpoint returns existing stored IDs without recreating
    sync_res = client.post("/api/voice/agents/auto-discover", json={"forceRefresh": False})
    assert sync_res.status_code == 200
    results = sync_res.json()["results"]
    assert results["elevenlabs"]["agentId"] == "agent_el_found"
    assert results["elevenlabs"]["action"] == "existing"
    assert results["fish-audio"]["agentId"] == "agt_fish_created"
    assert results["fish-audio"]["action"] == "existing"


def test_speech_locale_maps_locales_safely() -> None:
    from app.services.voice.speech_locale import (
        browser_recognition_bcp47,
        elevenlabs_agent_language,
        is_misdetected_for_locale,
        is_plausible_elevenlabs_voice_id,
        normalize_speech_locale,
        stt_iso6391,
        stt_order_for_locale,
    )

    assert normalize_speech_locale(None) == "en-IN"
    assert normalize_speech_locale("en-US") == "en-IN"
    assert stt_iso6391("hinglish") is None
    assert stt_iso6391("hi-IN") == "hi"
    assert stt_iso6391("en-IN") == "en"
    assert is_misdetected_for_locale("hinglish", "spanish") is True
    assert is_misdetected_for_locale("hinglish", "es") is True
    assert is_misdetected_for_locale("hinglish", "urdu") is True
    assert is_misdetected_for_locale("hinglish", "english") is False
    assert is_misdetected_for_locale("en-IN", "hindi") is True
    assert is_misdetected_for_locale("en-IN", "english") is False
    assert browser_recognition_bcp47("hinglish") == "en-IN"
    assert browser_recognition_bcp47("hi") == "hi-IN"
    assert elevenlabs_agent_language("hinglish") == "en"
    assert elevenlabs_agent_language("hi") == "hi"
    assert stt_order_for_locale("hinglish", ["elevenlabs", "groq"])[0] == "groq"
    assert is_plausible_elevenlabs_voice_id("21m00Tcm4TlvDq8ikWAM") is True
    assert is_plausible_elevenlabs_voice_id("en-US-ChristopherNeural") is False


@pytest.mark.asyncio
async def test_groq_stt_receives_language_hint(monkeypatch: Any) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    from app.services.voice.speech_locale import WHISPER_HINGLISH_PROMPT

    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    prefs = {
        "voice": {
            "speechLocale": "hinglish",
            "sttOrder": ["groq"],
        }
    }
    db.rows[JarvisSettings][0].modelPreferences = prefs  # type: ignore[index]
    await upsert_secret(db, "groq", "gsk_test_lang_123")  # type: ignore[arg-type]

    captured: dict[str, Any] = {}

    async def spy_groq(
        self: Any,
        api_key: str,
        request: STTRequest,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> STTResponse:
        del self, api_key, request
        captured["language"] = language
        if prompt:
            captured["prompt"] = prompt
        return STTResponse(
            text="Hello JARVIS",
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=10,
            language_code="english",
        )

    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_groq", spy_groq)
    stt = STTService(db, FakeRedis())  # type: ignore[arg-type]
    res = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert res.text == "Hello JARVIS"
    assert captured.get("language") is None
    assert captured.get("prompt") == WHISPER_HINGLISH_PROMPT

    # Explicit Hindi locale still sends ISO-639-1 "hi"
    db.rows[JarvisSettings][0].modelPreferences = {  # type: ignore[index]
        "voice": {"speechLocale": "hi", "sttOrder": ["groq"]}
    }
    res_hi = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert res_hi.text == "Hello JARVIS"
    assert captured.get("language") == "hi"


@pytest.mark.asyncio
async def test_groq_stt_retries_gemini_when_spanish_misdetected(monkeypatch: Any) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    db.rows[JarvisSettings][0].modelPreferences = {  # type: ignore[index]
        "voice": {"speechLocale": "hinglish", "sttOrder": ["groq", "gemini"]}
    }
    await upsert_secret(db, "groq", "gsk_test_lang_123")  # type: ignore[arg-type]
    await upsert_secret(db, "gemini", "gem_test_key_123")  # type: ignore[arg-type]

    async def spanish_groq(*args: Any, **kwargs: Any) -> STTResponse:
        del args, kwargs
        return STTResponse(
            text="Hola de nuevo",
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=12,
            language_code="spanish",
        )

    async def ok_gemini(*args: Any, **kwargs: Any) -> STTResponse:
        del args, kwargs
        return STTResponse(
            text="Hello JARVIS",
            provider="gemini",
            model="gemini-2.5-flash",
            latency_ms=25,
        )

    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_groq", spanish_groq)
    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_gemini", ok_gemini)
    stt = STTService(db, FakeRedis())  # type: ignore[arg-type]
    res = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert res.provider == "gemini"
    assert res.text == "Hello JARVIS"


@pytest.mark.asyncio
@pytest.mark.parametrize("auth_error", [False, True])
async def test_hinglish_groq_hindi_verifies_with_gemini_and_keeps_fallback(
    monkeypatch: Any,
    auth_error: bool,
) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    db.rows[JarvisSettings][0].modelPreferences = {  # type: ignore[index]
        "voice": {"speechLocale": "hinglish", "sttOrder": ["groq", "gemini"]}
    }
    await upsert_secret(db, "groq", "gsk_test_lang_123")  # type: ignore[arg-type]
    await upsert_secret(db, "gemini", "gem_test_key_123")  # type: ignore[arg-type]

    async def devanagari_groq(*args: Any, **kwargs: Any) -> STTResponse:
        del args, kwargs
        return STTResponse(
            text="चेक माय शेड्यूल टुडे",
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=12,
            language_code="hindi",
        )

    async def english_gemini(*args: Any, **kwargs: Any) -> STTResponse:
        del args, kwargs
        return STTResponse(
            text="Check my schedule today",
            provider="gemini",
            model="gemini-2.5-flash",
            latency_ms=22,
        )

    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_groq", devanagari_groq)
    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_gemini", english_gemini)
    stt = STTService(db, FakeRedis())  # type: ignore[arg-type]
    res = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert res.provider == "gemini"
    assert res.text == "Check my schedule today"

    # If Gemini fails, fall back cleanly to Groq's Hindi transcript
    async def fail_gemini(*args: Any, **kwargs: Any) -> STTResponse:
        del args, kwargs
        if auth_error:
            raise VoiceProviderError(
                "Unauthorized", provider="gemini", authentication_error=True, status_code=401
            )
        raise VoiceProviderError("Gemini timeout", provider="gemini", timeout=True)

    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_gemini", fail_gemini)
    res_fb = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert res_fb.provider == "groq"
    assert res_fb.text == "चेक माय शेड्यूल टुडे"


@pytest.mark.asyncio
async def test_default_en_in_pins_english_and_rejects_devanagari(monkeypatch: Any) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    await upsert_secret(db, "groq", "gsk_test_lang_123")  # type: ignore[arg-type]
    await upsert_secret(db, "gemini", "gem_test_key_123")  # type: ignore[arg-type]

    captured: dict[str, Any] = {}

    async def bad_groq(
        self: Any,
        api_key: str,
        request: STTRequest,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> STTResponse:
        del self, api_key, request, prompt
        captured["groq_lang"] = language
        return STTResponse(
            text="हेलो जार्विस",
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=10,
            language_code="hindi",
        )

    async def ok_gemini(
        self: Any,
        api_key: str,
        request: STTRequest,
        *,
        prompt_text: str | None = None,
    ) -> STTResponse:
        del self, api_key, request
        captured["gem_prompt"] = prompt_text
        return STTResponse(
            text="Hello JARVIS",
            provider="gemini",
            model="gemini-2.5-flash",
            latency_ms=20,
        )

    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_groq", bad_groq)
    monkeypatch.setattr("app.services.voice.stt.STTService._transcribe_gemini", ok_gemini)
    stt = STTService(db, FakeRedis())  # type: ignore[arg-type]
    res = await stt.transcribe(STTRequest(audio_bytes=b"audio-bytes"))
    assert captured.get("groq_lang") == "en"
    assert "English" in (captured.get("gem_prompt") or "")
    assert res.provider == "gemini"
    assert res.text == "Hello JARVIS"


def test_elevenlabs_rejects_edge_voice_id() -> None:
    from app.services.voice.providers.elevenlabs import ElevenLabsProvider

    prov = ElevenLabsProvider(
        VoiceProviderConfig(
            name="elevenlabs",
            priority=1,
            enabled=True,
            api_key="test",
            default_voice_id="en-US-ChristopherNeural",
        )
    )
    assert prov._resolve_voice_id("en-US-ChristopherNeural") == "21m00Tcm4TlvDq8ikWAM"


@pytest.mark.asyncio
async def test_probe_elevenlabs_key_accepts_scoped_key_and_surfaces_invalid_detail() -> None:
    import httpx

    from app.services.voice.providers.elevenlabs import probe_elevenlabs_key

    def _scoped_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/user":
            return httpx.Response(
                401,
                json={
                    "detail": {
                        "status": "missing_permissions",
                        "message": "The API key you used is missing the permission user_read.",
                    }
                },
            )
        if request.url.path == "/v1/models":
            return httpx.Response(200, json=[{"model_id": "eleven_flash_v2_5"}])
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_scoped_handler)) as client:
        ok, detail = await probe_elevenlabs_key(client, "sk_scoped_123")
        assert ok is True
        assert "scoped" in detail

    def _invalid_handler(request: httpx.Request) -> httpx.Response:
        del request
        return httpx.Response(
            401,
            json={
                "detail": {
                    "status": "invalid_api_key",
                    "message": "Invalid API key",
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_invalid_handler)) as client:
        ok_bad, detail_bad = await probe_elevenlabs_key(client, "sk_bad_123")
        assert ok_bad is False
        assert detail_bad == "HTTP 401: Invalid API key"


def test_merge_live_call_config_defaults_and_clamps() -> None:
    assert merge_live_call_config(None) == dict(DEFAULT_LIVE_CALL)
    merged = merge_live_call_config(
        {
            "autoSendCapMs": 99999,
            "bargeInMinEnergy": 0.05,
            "micAutoGainControl": True,
        }
    )
    assert merged["autoSendCapMs"] == DEFAULT_LIVE_CALL["autoSendCapMs"]
    assert merged["bargeInMinEnergy"] == DEFAULT_LIVE_CALL["bargeInMinEnergy"]
    assert merged["micAutoGainControl"] is True
    assert merge_live_call_config({"autoSendCapMs": 1200})["autoSendCapMs"] == 1200
    assert (
        merge_live_call_config({"utteranceCeilingMs": 99999})["utteranceCeilingMs"]
        == DEFAULT_LIVE_CALL["utteranceCeilingMs"]
    )
    assert merge_live_call_config({"noCaptionCapMs": 7500})["noCaptionCapMs"] == 7500


@pytest.mark.parametrize(
    "policy",
    [
        {},
        {"fallbackOn": {"authenticationError": True}},
        {"fallbackOn": {"authenticationError": False}},
        {"enabled": False},
        {"maxFallbacks": 0},
        {"excludedProviders": ["groq"]},
    ],
)
async def test_gemini_auth_fallback(monkeypatch: Any, policy: dict) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "gemini,groq")
    monkeypatch.setattr(get_settings(), "gemini_billing_confirmed", True)
    from unittest.mock import AsyncMock

    import httpx

    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _InMemVoiceSession({JarvisSettings: [JarvisSettings(id="singleton")]})
    db.rows[JarvisSettings][0].modelPreferences = {
        "voice": {"speechLocale": "en-IN", "sttOrder": ["gemini", "groq"], **policy}
    }
    await upsert_secret(db, "gemini", "rejected_test_secret")
    await upsert_secret(db, "groq", "groq_test_secret")
    client = AsyncMock()
    client.post.return_value = httpx.Response(401)
    monkeypatch.setattr("app.services.voice.stt.get_http_client", lambda: client)
    groq = AsyncMock(
        return_value=STTResponse(text="Hello", provider="groq", model="whisper", latency_ms=4)
    )
    monkeypatch.setattr(STTService, "_transcribe_groq", groq)
    service = STTService(db, FakeRedis())
    request = STTRequest(audio_bytes=b"sample")
    if policy and not policy.get("fallbackOn", {}).get("authenticationError"):
        with pytest.raises(VoiceProviderError, match="Settings") as err:
            await service.transcribe(request)
        assert "rejected_test_secret" not in str(err.value)
        groq.assert_not_awaited()
    else:
        result = await service.transcribe(request)
        assert result.provider == "groq" and result.fallback_count == 1
    assert "?" not in client.post.call_args.args[0]
    assert client.post.call_args.kwargs["headers"]["x-goog-api-key"] == "rejected_test_secret"


@pytest.mark.asyncio
async def test_fish_audio_uses_free_model_and_retries_402(monkeypatch):
    from app.services.voice.providers.fish_audio import FishAudioProvider
    from app.services.voice.types import merge_voice_fallback_config

    seen_models: list[str] = []

    def handle(req: httpx.Request) -> httpx.Response:
        seen_models.append(req.headers.get("model", ""))
        if req.headers.get("model") == "s3-pro":
            return httpx.Response(
                402,
                json={"message": "Payment required. Use header model: s2.1-pro-free"},
            )
        return httpx.Response(200, content=b"x" * 128)

    merged = merge_voice_fallback_config({"providerModels": {"fish-audio": "s3-pro-free"}})
    assert merged["providerModels"]["fish-audio"] == "s2.1-pro-free"

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle), trust_env=False) as client:
        monkeypatch.setattr(
            "app.services.voice.providers.fish_audio.get_http_client", lambda: client
        )
        provider = FishAudioProvider(
            VoiceProviderConfig(
                name="fish-audio",
                api_key="fake",
                default_model="s3-pro-free",
                default_voice_id="",
                priority=1,
                enabled=True,
            )
        )
        result = await provider.synthesize(TTSRequest(text="Hello", model="s3-pro"))
        assert result.audio == b"x" * 128
        assert result.model == "s2.1-pro-free"
        assert seen_models == ["s3-pro", "s2.1-pro-free"]

        seen_models.clear()
        free = await provider.synthesize(TTSRequest(text="Hello"))
        assert free.model == "s2.1-pro-free"
        assert seen_models == ["s2.1-pro-free"]


@pytest.mark.asyncio
async def test_elevenlabs_probe_skips_library_voice(monkeypatch):
    from app.services.voice.providers.elevenlabs import probe_elevenlabs_synthesis

    probed: list[str] = []

    def handle(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/v1/voices"):
            return httpx.Response(
                200,
                json={
                    "voices": [
                        {
                            "voice_id": "21m00Tcm4TlvDq8ikWAM",
                            "name": "Rachel",
                            "category": "premade",
                        },
                        {
                            "voice_id": "cloneVoice1234567890",
                            "name": "Mine",
                            "category": "cloned",
                        },
                    ]
                },
            )
        probed.append(req.url.path.rsplit("/", 1)[-1])
        if req.url.path.endswith("/21m00Tcm4TlvDq8ikWAM"):
            return httpx.Response(
                402,
                json={"detail": {"message": "Free users cannot use library voices via the API"}},
            )
        return httpx.Response(200, content=b"x" * 300)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle), trust_env=False) as client:
        ok, detail = await probe_elevenlabs_synthesis(client, "fake")
    assert ok is True
    assert "verified" in detail.lower()
    assert probed[0] == "cloneVoice1234567890"
