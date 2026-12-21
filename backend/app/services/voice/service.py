"""
File: service.py
Description: High-level VoiceService orchestrating DB-backed secrets, JarvisSettings,
             Redis TTS caching, monthly usage tracking, and automatic provider fallback.

Responsibilities:
    - Build a request-scoped VoiceProviderRegistry hydrated from encrypted DB secrets
      (ProviderSecret) with optional .env fallback — zero .env keys required.
    - Respect JarvisSettings (`activeVoiceProvider`, `activeVoiceId`, `pairedEdgeVoiceId`,
      `murfMonthlyCharCap`, `reserveMurfForLiveCall`, `modelPreferences.voice`).
    - Cache TTS responses in Redis and record per-provider monthly usage counters.
    - Provide unified methods for synthesis, streaming, voices, cloning, agents, health, usage.

Dependencies:
    - redis.asyncio
    - sqlalchemy.ext.asyncio
    - app.core.utils
    - app.services.secrets
    - app.services.voice.providers
    - app.services.voice.registry
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import os
import re
from collections.abc import AsyncIterator
from dataclasses import asdict, replace
from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    get_jarvis_settings,
    redis_get_str,
    redis_incr,
    redis_set_str,
    resolve_account_scope,
    tenant_redis_key,
)
from app.db.models.cms import Experience, Project, SkillGroup
from app.db.models.jarvis import JarvisProposal
from app.services.llm_router import PAID_POLICIES
from app.services.secrets import (
    get_secret_status_map,
    resolve_many_secrets,
    resolve_secret,
    upsert_secret,
)
from app.services.voice.base import BaseVoiceProvider
from app.services.voice.providers import (
    AzureSpeechProvider,
    CartesiaVoiceProvider,
    EdgeTTSProvider,
    ElevenLabsProvider,
    FishAudioProvider,
    GoogleCloudTTSProvider,
    MurfVoiceProvider,
    OpenAITTSProvider,
)
from app.services.voice.registry import VoiceProviderRegistry
from app.services.voice.speech_locale import (
    elevenlabs_agent_language,
    is_plausible_elevenlabs_voice_id,
)
from app.services.voice.types import (
    DEFAULT_PROVIDER_MODELS,
    DEFAULT_PROVIDER_VOICES,
    FallbackConfig,
    TTSRequest,
    TTSResponse,
    VoiceAgentConfig,
    VoiceAgentSession,
    VoiceInfo,
    VoiceProviderConfig,
    VoiceProviderError,
    merge_voice_fallback_config,
    normalize_provider_name,
)

VOICE_SECRET_KEYS = [
    "cartesia",
    "fish_audio_tts",
    "fish_audio_agents",
    "fish_audio_agent_id",
    "murf",
    "elevenlabs",
    "elevenlabs_agent_id",
    "openai",
    "azure_speech",
    "azure_speech_region",
    "google_tts",
    "gemini",
]

RECRUITER_SYSTEM_PROMPT = (
    "You are JARVIS Recruiter AI representing Divyesh Bakaraniya, Full-Stack & AI Engineer. "
    "Answer questions concisely using only published portfolio projects, experience, skills, "
    "and active resume highlights."
)

_OPENAI_BUILTIN_VOICES = frozenset({"alloy", "echo", "fable", "onyx", "nova", "shimmer"})
_MURF_VOICE_PATTERN = re.compile(r"^[a-z]{2}-[A-Z]{2}-[a-z0-9-]+$", re.IGNORECASE)
_NEURAL_VOICE_PATTERN = re.compile(
    r"^[a-z]{2}-[A-Z]{2}-.+(?:Neural|Standard|Wavenet)", re.IGNORECASE
)


class VoiceService:
    """Unified voice service resolving DB-backed secrets and fallback policies dynamically."""

    def __init__(self, db: AsyncSession, redis_client: Redis | None = None) -> None:
        self.db = db
        self.redis = redis_client

    @staticmethod
    def _month_key() -> str:
        return datetime.now(UTC).strftime("%Y%m")

    async def _get_monthly_chars(self, provider_name: str) -> int:
        if self.redis is None:
            return 0
        key = tenant_redis_key(
            None, f"jarvis:voice:usage:{provider_name}:{self._month_key()}:chars"
        )
        raw = await redis_get_str(self.redis, key)
        try:
            return int(raw) if raw else 0
        except ValueError:
            return 0

    async def _record_usage(self, provider_name: str, text_len: int) -> None:
        if self.redis is None:
            return
        mk = self._month_key()
        ttl = 60 * 60 * 24 * 45
        await redis_incr(
            self.redis,
            tenant_redis_key(None, f"jarvis:voice:usage:{provider_name}:{mk}:req"),
            amount=1,
            ex=ttl,
        )
        await redis_incr(
            self.redis,
            tenant_redis_key(None, f"jarvis:voice:usage:{provider_name}:{mk}:chars"),
            amount=max(1, text_len),
            ex=ttl,
        )

    async def build_context(
        self,
    ) -> tuple[VoiceProviderRegistry, FallbackConfig, str | None, dict[str, dict[str, Any]], Any]:
        """Hydrate registry, fallback config, active provider, and secret status from DB."""
        settings_row = await get_jarvis_settings(self.db, create_if_missing=False)
        secrets = await resolve_many_secrets(self.db, VOICE_SECRET_KEYS)
        secret_statuses = await get_secret_status_map(self.db, VOICE_SECRET_KEYS)

        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged_cfg = merge_voice_fallback_config(raw_prefs)
        fallback_cfg = FallbackConfig.from_dict(merged_cfg)
        provider_voices = merged_cfg["providerVoices"]
        provider_models = merged_cfg["providerModels"]
        timeout_ms = int(merged_cfg.get("timeoutMs", 30000))

        paired_edge_voice = (
            settings_row.pairedEdgeVoiceId if settings_row else None
        ) or "en-US-ChristopherNeural"
        active_voice_id = settings_row.activeVoiceId if settings_row else None
        active_provider = normalize_provider_name(
            settings_row.activeVoiceProvider if settings_row else "edge"
        )
        if active_provider == "kokoro":
            # Client-only WebWorker engine; server falls back cleanly to configured chain
            active_provider = None

        murf_cap = (
            settings_row.murfMonthlyCharCap
            if settings_row and settings_row.murfMonthlyCharCap is not None
            else 100000
        )
        reserve_murf_live = bool(settings_row.reserveMurfForLiveCall) if settings_row else False
        murf_used = await self._get_monthly_chars("murf")

        registry = VoiceProviderRegistry(redis_client=self.redis)
        registry.register_factory("cartesia", CartesiaVoiceProvider)
        registry.register_factory("fish-audio", FishAudioProvider)
        registry.register_factory("murf", MurfVoiceProvider)
        registry.register_factory("elevenlabs", ElevenLabsProvider)
        registry.register_factory("openai", OpenAITTSProvider)
        registry.register_factory("azure", AzureSpeechProvider)
        registry.register_factory("google", GoogleCloudTTSProvider)
        registry.register_factory("edge-tts", EdgeTTSProvider)

        def _voice_for(name: str, fallback: str) -> str:
            pv = provider_voices.get(name) or DEFAULT_PROVIDER_VOICES.get(name, fallback)
            if active_provider == name and active_voice_id:
                if name == "elevenlabs" and not is_plausible_elevenlabs_voice_id(active_voice_id):
                    return pv
                return active_voice_id
            return pv

        configs = [
            VoiceProviderConfig(
                name="cartesia",
                priority=0,
                enabled=bool(secrets.get("cartesia")),
                api_key=secrets.get("cartesia"),
                models=["sonic-3.6", "sonic-3.5"],
                default_model="sonic-3.6",
                default_voice_id=_voice_for("cartesia", DEFAULT_PROVIDER_VOICES["cartesia"]),
                supports_streaming=True,
                supports_realtime=True,
                timeout_ms=timeout_ms,
            ),
            VoiceProviderConfig(
                name="fish-audio",
                priority=1,
                enabled=bool(secrets.get("fish_audio_tts") or secrets.get("fish_audio_agents")),
                api_key=secrets.get("fish_audio_tts"),
                agents_api_key=secrets.get("fish_audio_agents"),
                base_url="https://api.fish.audio",
                models=["s3-pro", "s3-pro-free", "drama-3", "live-3", "realtime-1-mini"],
                default_model=provider_models.get("fish-audio")
                or DEFAULT_PROVIDER_MODELS["fish-audio"],
                default_voice_id=_voice_for("fish-audio", ""),
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                timeout_ms=timeout_ms,
                extra={"agent_id": secrets.get("fish_audio_agent_id") or ""},
            ),
            VoiceProviderConfig(
                name="murf",
                priority=2,
                enabled=bool(secrets.get("murf")),
                api_key=secrets.get("murf"),
                base_url="https://api.murf.ai",
                models=["GEN2", "FALCON", "falcon-2.1"],
                default_model=provider_models.get("murf") or DEFAULT_PROVIDER_MODELS["murf"],
                default_voice_id=_voice_for("murf", "en-US-ken"),
                supports_streaming=True,
                supports_realtime=False,
                timeout_ms=timeout_ms,
                extra={
                    "monthly_char_cap": murf_cap,
                    "monthly_chars_used": murf_used,
                    "reserve_for_live_call": reserve_murf_live,
                },
            ),
            VoiceProviderConfig(
                name="elevenlabs",
                priority=3,
                enabled=bool(secrets.get("elevenlabs")),
                api_key=secrets.get("elevenlabs"),
                base_url="https://api.elevenlabs.io",
                models=["eleven_turbo_v2_5", "eleven_flash_v2_5", "eleven_multilingual_v2"],
                default_model=provider_models.get("elevenlabs")
                or DEFAULT_PROVIDER_MODELS["elevenlabs"],
                default_voice_id=_voice_for("elevenlabs", "21m00Tcm4TlvDq8ikWAM"),
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                timeout_ms=timeout_ms,
                extra={"agent_id": secrets.get("elevenlabs_agent_id") or ""},
            ),
            VoiceProviderConfig(
                name="openai",
                priority=4,
                enabled=bool(secrets.get("openai")),
                api_key=secrets.get("openai"),
                base_url="https://api.openai.com",
                models=["tts-1", "tts-1-hd", "gpt-4o-mini-tts"],
                default_model=provider_models.get("openai") or DEFAULT_PROVIDER_MODELS["openai"],
                default_voice_id=_voice_for("openai", "onyx"),
                supports_streaming=True,
                timeout_ms=timeout_ms,
            ),
            VoiceProviderConfig(
                name="azure",
                priority=5,
                enabled=bool(secrets.get("azure_speech")),
                api_key=secrets.get("azure_speech"),
                region=secrets.get("azure_speech_region") or "eastus",
                models=["neural"],
                default_model="neural",
                default_voice_id=_voice_for("azure", "en-US-GuyNeural"),
                timeout_ms=timeout_ms,
            ),
            VoiceProviderConfig(
                name="google",
                priority=6,
                enabled=bool(secrets.get("google_tts")),
                api_key=secrets.get("google_tts"),
                base_url="https://texttospeech.googleapis.com",
                models=["standard", "wavenet", "studio"],
                default_model=provider_models.get("google") or DEFAULT_PROVIDER_MODELS["google"],
                default_voice_id=_voice_for("google", "en-US-Standard-D"),
                timeout_ms=timeout_ms,
            ),
            VoiceProviderConfig(
                name="edge-tts",
                priority=7,
                enabled=True,
                models=["edge"],
                default_model="edge",
                default_voice_id=paired_edge_voice,
                supports_streaming=True,
                timeout_ms=timeout_ms,
            ),
        ]

        # Register all providers (even unconfigured ones directly so health check lists all)
        factory_map = {
            "cartesia": CartesiaVoiceProvider,
            "fish-audio": FishAudioProvider,
            "murf": MurfVoiceProvider,
            "elevenlabs": ElevenLabsProvider,
            "openai": OpenAITTSProvider,
            "azure": AzureSpeechProvider,
            "google": GoogleCloudTTSProvider,
            "edge-tts": EdgeTTSProvider,
        }
        for cfg in configs:
            registry.register_provider(factory_map[cfg.name](cfg))

        return registry, fallback_cfg, active_provider, secret_statuses, settings_row

    def _cache_key(self, request: TTSRequest, active_provider: str | None) -> str:
        digest = hashlib.sha256(
            json.dumps(
                {
                    "text": request.text.strip(),
                    "voice": request.voice_id or "",
                    "model": request.model or "",
                    "format": request.format,
                    "speed": request.speed,
                    "provider": normalize_provider_name(request.provider) or active_provider or "",
                    "version": 2,
                },
                sort_keys=True,
            ).encode("utf-8")
        ).hexdigest()
        return tenant_redis_key(None, f"jarvis:voice:cache:{digest}")

    @staticmethod
    def _voice_id_matches_provider(provider_name: str, voice_id: str | None) -> bool:
        if not voice_id or not voice_id.strip():
            return False
        vid = voice_id.strip()
        if provider_name == "cartesia":
            return bool(re.fullmatch(r"[0-9a-fA-F-]{36}", vid))
        if provider_name == "openai":
            return vid in _OPENAI_BUILTIN_VOICES
        if provider_name == "elevenlabs":
            return is_plausible_elevenlabs_voice_id(vid)
        if provider_name == "murf":
            return bool(_MURF_VOICE_PATTERN.fullmatch(vid))
        if provider_name in ("azure", "google", "edge-tts"):
            return bool(_NEURAL_VOICE_PATTERN.fullmatch(vid)) or "Neural" in vid
        if provider_name == "fish-audio":
            return (
                "Neural" not in vid
                and not vid.startswith("en-US-ken")
                and len(vid) >= 6
                and not _MURF_VOICE_PATTERN.fullmatch(vid)
            )
        return True

    def _scoped_tts_request(
        self,
        provider: BaseVoiceProvider,
        request: TTSRequest,
        settings_row: Any,
        *,
        provider_voices: dict[str, str] | None = None,
    ) -> TTSRequest:
        """Pick a voice id valid for this provider (avoid leaking Edge/Murf ids across fallback)."""
        pname = provider.name
        active_pv = (
            normalize_provider_name(settings_row.activeVoiceProvider) if settings_row else None
        )
        active_vid = (settings_row.activeVoiceId or "").strip() if settings_row else ""
        pv_map = provider_voices or {}

        chosen: str | None = None
        if self._voice_id_matches_provider(pname, request.voice_id):
            chosen = (request.voice_id or "").strip()
        elif active_pv == pname and self._voice_id_matches_provider(pname, active_vid):
            chosen = active_vid
        else:
            pref = (pv_map.get(pname) or "").strip()
            if self._voice_id_matches_provider(pname, pref):
                chosen = pref
            elif self._voice_id_matches_provider(pname, provider.config.default_voice_id):
                chosen = (provider.config.default_voice_id or "").strip()

        model = (
            request.model
            if request.model in provider.config.models
            else provider.config.default_model
        )
        if (
            getattr(settings_row, "llmRotationPolicy", None) not in PAID_POLICIES
            and pname == "fish-audio"
        ):
            model = "s3-pro-free"
        return replace(request, voice_id=chosen, provider=pname, model=model)

    @staticmethod
    def _cost_safe_fallback(fallback: FallbackConfig, settings_row: Any) -> FallbackConfig:
        if getattr(settings_row, "llmRotationPolicy", None) in PAID_POLICIES:
            return fallback
        confirmed = {name.strip() for name in os.getenv("JARVIS_CONFIRMED_FREE_TTS", "").split(",")}
        allowed = {"fish-audio", "edge-tts"} | (confirmed & {"cartesia", "murf", "elevenlabs"})
        return replace(
            fallback,
            excluded_providers=list(
                set(fallback.excluded_providers)
                | ({"cartesia", "murf", "elevenlabs", "openai", "azure", "google"} - allowed)
            ),
        )

    def _override_for_use_case(self, settings_row: Any, use_case: str) -> str | None:
        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged = merge_voice_fallback_config(raw_prefs)
        ov = merged["providerOverrides"].get(use_case)
        if isinstance(ov, str) and ov not in ("", "auto"):
            return normalize_provider_name(ov)
        return None

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        """Synthesize audio with Redis caching and automatic provider fallback."""
        registry, fallback_cfg, active_provider, _, settings_row = await self.build_context()
        fallback_cfg = self._cost_safe_fallback(fallback_cfg, settings_row)
        primary = (
            normalize_provider_name(request.provider)
            or self._override_for_use_case(settings_row, request.use_case)
            or active_provider
        )

        cache_ttl = request.cache_ttl_sec
        if cache_ttl is None:
            cache_ttl = 3600
        if self.redis is not None and cache_ttl > 0 and len(request.text) <= 2000:
            ckey = self._cache_key(request, primary)
            cached_raw = await redis_get_str(self.redis, ckey)
            if cached_raw:
                try:
                    meta = json.loads(cached_raw)
                    audio_bytes = base64.b64decode(meta["audio_b64"])
                    return TTSResponse(
                        audio=audio_bytes,
                        provider=str(meta["provider"]),
                        model=str(meta["model"]),
                        voice_id=str(meta["voice_id"]),
                        latency_ms=1,
                        content_type=str(meta.get("content_type", "audio/mpeg")),
                        fallback_count=0,
                        cached=True,
                        trace_id=meta.get("trace_id"),
                    )
                except (ValueError, KeyError, TypeError):
                    pass

        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged_voice = merge_voice_fallback_config(raw_prefs)
        provider_voices = merged_voice.get("providerVoices") or {}

        async def _synthesize_scoped(p: BaseVoiceProvider) -> TTSResponse:
            scoped = self._scoped_tts_request(
                p, request, settings_row, provider_voices=provider_voices
            )
            return await p.synthesize(scoped)

        resp, fallback_count = await registry.execute_with_fallback(
            _synthesize_scoped,
            primary_provider=primary,
            fallback_config=fallback_cfg,
            use_case=request.use_case,
        )
        resp.fallback_count = fallback_count
        await self._record_usage(resp.provider, len(request.text))

        if self.redis is not None and cache_ttl > 0 and resp.audio and len(request.text) <= 2000:
            ckey = self._cache_key(request, primary)
            payload = json.dumps(
                {
                    "provider": resp.provider,
                    "model": resp.model,
                    "voice_id": resp.voice_id,
                    "content_type": resp.content_type,
                    "trace_id": resp.trace_id,
                    "audio_b64": base64.b64encode(resp.audio).decode("ascii"),
                }
            )
            await redis_set_str(self.redis, ckey, payload, ex=cache_ttl)

        return resp

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[tuple[bytes, str, int]]:
        """Stream audio chunks with automatic fallback before first chunk."""
        registry, fallback_cfg, active_provider, _, settings_row = await self.build_context()
        fallback_cfg = self._cost_safe_fallback(fallback_cfg, settings_row)
        primary = (
            normalize_provider_name(request.provider)
            or self._override_for_use_case(settings_row, "streaming")
            or active_provider
        )
        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged_voice = merge_voice_fallback_config(raw_prefs)
        provider_voices = merged_voice.get("providerVoices") or {}

        def _scope_stream(p: BaseVoiceProvider, req: TTSRequest) -> TTSRequest:
            return self._scoped_tts_request(p, req, settings_row, provider_voices=provider_voices)

        used_provider: str | None = None
        async for chunk, provider_name, fallback_count in registry.stream_with_fallback(
            request,
            primary_provider=primary,
            fallback_config=fallback_cfg,
            scope_request=_scope_stream,
        ):
            used_provider = provider_name
            yield chunk, provider_name, fallback_count
        if used_provider:
            await self._record_usage(used_provider, len(request.text))

    async def list_voices(self, provider: str | None = None) -> list[VoiceInfo]:
        """List available voices from one provider or all configured providers."""
        registry, _, _, _, _ = await self.build_context()
        target = normalize_provider_name(provider)
        voices: list[VoiceInfo] = []
        for prov_meta in registry.list_registered():
            name = prov_meta["name"]
            if target and name != target:
                continue
            prov = registry.get_provider(name)
            if prov is None or not prov.is_configured:
                continue
            try:
                voices.extend(await prov.list_voices())
            except VoiceProviderError:
                continue
        return voices

    async def create_voice_clone(
        self,
        name: str,
        reference_audio: bytes,
        *,
        provider: str | None = None,
        description: str | None = None,
    ) -> dict[str, str]:
        """Clone a voice using Fish Audio or ElevenLabs."""
        registry, fallback_cfg, _, _, _ = await self.build_context()
        target = normalize_provider_name(provider) or "fish-audio"
        prov = registry.get_provider(target)
        if prov is not None and prov.is_configured and prov.config.supports_voice_cloning:
            voice_id = await prov.create_voice_clone(name, reference_audio, description=description)
            return {"voiceId": voice_id, "provider": prov.name}

        # Try fallback cloning provider
        for cand in registry.resolve_candidate_order(
            primary_provider=target, fallback_config=fallback_cfg, use_case="tts"
        ):
            if cand.config.supports_voice_cloning:
                voice_id = await cand.create_voice_clone(
                    name, reference_audio, description=description
                )
                return {"voiceId": voice_id, "provider": cand.name}

        raise VoiceProviderError(
            "No voice cloning provider configured (save Fish Audio or ElevenLabs key in Settings).",
            provider=target,
            retryable=False,
        )

    async def mint_realtime_token(
        self,
        *,
        provider: str | None = None,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        """Negotiate a browser live-call realtime WebSocket endpoint or ephemeral token."""
        registry, fallback_cfg, active_provider, _, settings_row = await self.build_context()
        preferred = (
            normalize_provider_name(provider)
            or self._override_for_use_case(settings_row, "realtime")
            or active_provider
        )
        order = registry.resolve_candidate_order(
            primary_provider=preferred,
            fallback_config=fallback_cfg,
            use_case="realtime",
        )
        for idx, cand in enumerate(order):
            if cand.name == "fish-audio" and cand.is_configured:
                return {
                    "provider": "fish-audio",
                    "mode": "fish-ws-proxy",
                    "websocketUrl": "/api/voice/realtime/ws",
                    "token": "",
                    "agentId": agent_id,
                    "expiresAt": (datetime.now(UTC) + timedelta(minutes=15)).isoformat(),
                    "sttToken": None,
                    "sttWebsocketUrl": None,
                    "fallbackCount": idx,
                }
            if cand.name == "elevenlabs" and isinstance(cand, ElevenLabsProvider):
                try:
                    tok = await cand.mint_realtime_token(agent_id=agent_id)
                    return {
                        "provider": tok.provider,
                        "mode": tok.mode,
                        "websocketUrl": tok.websocket_url,
                        "token": tok.token,
                        "agentId": tok.agent_id,
                        "expiresAt": tok.expires_at,
                        "sttToken": tok.stt_token,
                        "sttWebsocketUrl": tok.stt_websocket_url,
                        "fallbackCount": idx,
                    }
                except VoiceProviderError:
                    continue

        return {
            "provider": "edge-tts",
            "mode": "unified-hybrid-ws",
            "websocketUrl": "/api/voice/realtime/ws",
            "token": "",
            "agentId": None,
            "expiresAt": (datetime.now(UTC) + timedelta(minutes=15)).isoformat(),
            "sttToken": None,
            "sttWebsocketUrl": None,
            "fallbackCount": len(order),
        }

    async def ensure_provider_agent_id(
        self,
        provider_name: str,
        *,
        force_refresh: bool = False,
        assistant_name: str = "JARVIS",
    ) -> dict[str, Any]:
        """Auto-discover an existing Voice Agent ID or create & store one in DB Vault."""
        norm = normalize_provider_name(provider_name) or provider_name
        agent_secret_map = {
            "elevenlabs": "elevenlabs_agent_id",
            "fish-audio": "fish_audio_agent_id",
        }
        secret_key = agent_secret_map.get(norm)
        if not secret_key:
            return {"ok": False, "provider": norm, "detail": "Provider has no agent ID vault key."}

        if not force_refresh:
            existing = await resolve_secret(self.db, secret_key)
            if existing:
                return {
                    "ok": True,
                    "provider": norm,
                    "agentId": existing,
                    "action": "existing",
                }

        registry, _, _, _, settings_row = await self.build_context()
        prov = registry.get_provider(norm)
        if prov is None or not prov.is_configured:
            return {
                "ok": False,
                "provider": norm,
                "action": "skipped",
                "detail": f"{norm} API key not configured.",
            }

        try:
            agents = await prov.list_voice_agents()
        except VoiceProviderError as exc:
            return {
                "ok": False,
                "provider": norm,
                "action": "error",
                "detail": str(exc),
            }

        selected_id = ""
        action = "discovered"
        if agents:
            preferred = next(
                (
                    a
                    for a in agents
                    if any(
                        kw in str(a.get("name", "")).lower()
                        for kw in ("jarvis", "recruiter", assistant_name.lower())
                    )
                ),
                agents[0],
            )
            selected_id = str(preferred.get("agent_id") or "").strip()
            if (
                norm == "fish-audio"
                and selected_id
                and preferred.get("publication_state") == "draft"
            ):
                with contextlib.suppress(VoiceProviderError):
                    await prov.publish_voice_agent(selected_id)
        else:
            try:
                raw_prefs = (
                    settings_row.modelPreferences.get("voice")
                    if settings_row and isinstance(settings_row.modelPreferences, dict)
                    else None
                )
                merged_voice = merge_voice_fallback_config(raw_prefs)
                speech_loc = str(merged_voice.get("speechLocale") or "en-IN")
                if norm == "elevenlabs" and isinstance(prov, ElevenLabsProvider):
                    voice_id = prov._resolve_voice_id(prov.config.default_voice_id)
                    if not is_plausible_elevenlabs_voice_id(voice_id):
                        voice_id = await prov._pick_account_voice_id()
                    selected_id = await prov.create_voice_agent(
                        VoiceAgentConfig(
                            name=f"{assistant_name} Recruiter AI",
                            system_prompt=RECRUITER_SYSTEM_PROMPT,
                            voice_id=voice_id,
                            model="eleven_flash_v2_5",
                            metadata={
                                "language": elevenlabs_agent_language(speech_loc),
                                "speechLocale": speech_loc,
                            },
                        )
                    )
                else:
                    active_pv = (
                        normalize_provider_name(settings_row.activeVoiceProvider)
                        if settings_row
                        else None
                    )
                    voice_id = prov.config.default_voice_id or (
                        settings_row.activeVoiceId if settings_row and active_pv == norm else ""
                    )
                    selected_id = await prov.create_voice_agent(
                        VoiceAgentConfig(
                            name=f"{assistant_name} Recruiter AI",
                            system_prompt=RECRUITER_SYSTEM_PROMPT,
                            voice_id=voice_id or "",
                            model="live-3" if norm == "fish-audio" else "eleven_flash_v2_5",
                        )
                    )
                action = "created"
            except VoiceProviderError as exc:
                return {
                    "ok": False,
                    "provider": norm,
                    "action": "error",
                    "detail": str(exc),
                }

        if not selected_id:
            return {
                "ok": False,
                "provider": norm,
                "action": "error",
                "detail": f"{norm} returned an empty agent ID.",
            }

        try:
            await upsert_secret(self.db, secret_key, selected_id)
        except ValueError as exc:
            return {
                "ok": False,
                "provider": norm,
                "agentId": selected_id,
                "action": "error",
                "detail": str(exc),
            }

        return {
            "ok": True,
            "provider": norm,
            "agentId": selected_id,
            "secretKey": secret_key,
            "action": action,
        }

    async def auto_configure_agents(
        self,
        *,
        provider: str | None = None,
        force_refresh: bool = False,
    ) -> dict[str, Any]:
        """Discover or provision Voice Agent IDs for configured ElevenLabs & Fish Audio keys."""
        settings_row = await get_jarvis_settings(self.db, create_if_missing=False)
        assistant_name = (settings_row.assistantName if settings_row else None) or "JARVIS"
        targets = (
            [normalize_provider_name(provider) or provider]
            if provider
            else ["fish-audio", "elevenlabs"]
        )
        results: dict[str, Any] = {}
        for target in targets:
            if target in ("fish-audio", "elevenlabs"):
                results[target] = await self.ensure_provider_agent_id(
                    target,
                    force_refresh=force_refresh,
                    assistant_name=assistant_name,
                )
        return {"results": results}

    async def create_recruiter_session(
        self,
        username: str = "divyesh",
        *,
        provider: str | None = None,
    ) -> dict[str, Any]:
        """Create a browser Voice Agent session (Fish Audio -> ElevenAgents -> unified fallback)."""
        registry, fallback_cfg, active_provider, _, settings_row = await self.build_context()
        preferred = (
            normalize_provider_name(provider)
            or self._override_for_use_case(settings_row, "voice-agent")
            or active_provider
        )
        candidates = registry.resolve_candidate_order(
            primary_provider=preferred,
            fallback_config=fallback_cfg,
            use_case="voice-agent",
        )
        for cand in candidates:
            if cand.name == "fish-audio" and cand.is_configured:
                try:
                    saved_fish = str(cand.config.extra.get("agent_id") or "").strip()
                    if not saved_fish:
                        ensured = await self.ensure_provider_agent_id("fish-audio")
                        saved_fish = str(ensured.get("agentId") or "").strip()
                    if not saved_fish:
                        saved_fish = await cand.create_voice_agent(
                            VoiceAgentConfig(
                                name=f"Recruiter AI - {username}",
                                system_prompt=RECRUITER_SYSTEM_PROMPT,
                                voice_id=(settings_row.activeVoiceId if settings_row else "") or "",
                                model="live-3",
                            )
                        )
                    session: VoiceAgentSession = await cand.create_agent_session(saved_fish)
                    return {
                        "mode": "voice-agent",
                        "provider": session.provider,
                        "sessionId": session.session_id,
                        "agentId": session.agent_id,
                        "token": session.token,
                        "expiresAt": session.expires_at,
                        "websocketUrl": session.websocket_url,
                    }
                except VoiceProviderError:
                    continue

            if cand.name == "elevenlabs" and isinstance(cand, ElevenLabsProvider):
                try:
                    saved_agent = str(cand.config.extra.get("agent_id") or "").strip()
                    if not saved_agent:
                        ensured = await self.ensure_provider_agent_id("elevenlabs")
                        saved_agent = str(ensured.get("agentId") or "").strip()
                    if not saved_agent:
                        raw_prefs = (
                            settings_row.modelPreferences.get("voice")
                            if settings_row and isinstance(settings_row.modelPreferences, dict)
                            else None
                        )
                        merged_voice = merge_voice_fallback_config(raw_prefs)
                        speech_loc = str(merged_voice.get("speechLocale") or "en-IN")
                        el_voice = cand._resolve_voice_id(cand.config.default_voice_id)
                        if not is_plausible_elevenlabs_voice_id(el_voice):
                            el_voice = await cand._pick_account_voice_id()
                        saved_agent = await cand.create_voice_agent(
                            VoiceAgentConfig(
                                name=f"Recruiter AI - {username}",
                                system_prompt=RECRUITER_SYSTEM_PROMPT,
                                voice_id=el_voice,
                                model="eleven_flash_v2_5",
                                metadata={
                                    "language": elevenlabs_agent_language(speech_loc),
                                    "speechLocale": speech_loc,
                                },
                            )
                        )
                    session = await cand.create_agent_session(saved_agent)
                    return {
                        "mode": "voice-agent",
                        "provider": session.provider,
                        "sessionId": session.session_id,
                        "agentId": session.agent_id,
                        "token": session.token,
                        "expiresAt": session.expires_at,
                        "websocketUrl": session.websocket_url,
                    }
                except VoiceProviderError:
                    continue

        best = await registry.get_best_provider("tts", fallback_config=fallback_cfg)
        return {
            "mode": "unified-tts",
            "provider": best.name if best else "edge-tts",
            "sessionId": f"recruiter-{username}",
            "agentId": "recruiter-fallback",
            "token": "",
            "expiresAt": datetime.now(UTC).isoformat(),
            "websocketUrl": "/api/voice/realtime/ws",
        }

    async def execute_live_tool_call(
        self,
        name: str,
        arguments: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Execute read-only portfolio tools immediately; gate write actions behind JarvisProposal."""
        args = arguments or {}
        if name == "search_portfolio":
            query = str(args.get("query") or "").strip().lower()
            projects = (
                (await self.db.execute(select(Project).where(Project.isPublished.is_(True))))
                .scalars()
                .all()
            )
            experiences = (
                (await self.db.execute(select(Experience).where(Experience.isPublished.is_(True))))
                .scalars()
                .all()
            )
            skills = (
                (await self.db.execute(select(SkillGroup).where(SkillGroup.isPublished.is_(True))))
                .scalars()
                .all()
            )
            matched_projects = [
                {"title": p.title, "summary": p.summary, "techStack": p.techStack}
                for p in projects
                if not query
                or query in p.title.lower()
                or query in p.summary.lower()
                or any(query in t.lower() for t in p.techStack)
            ][:5]
            matched_exp = [
                {"role": e.role, "company": e.company, "period": e.period}
                for e in experiences
                if not query or query in e.role.lower() or query in e.company.lower()
            ][:4]
            matched_skills = [
                {"title": s.title, "items": s.items}
                for s in skills
                if not query or query in s.title.lower() or any(query in i.lower() for i in s.items)
            ][:5]
            return {
                "ok": True,
                "projects": matched_projects,
                "experiences": matched_exp,
                "skills": matched_skills,
            }

        if name in ("schedule_meeting", "send_resume"):
            payload_json = {"tool": name, "arguments": args}
            digest = hashlib.sha256(json.dumps(payload_json, sort_keys=True).encode()).hexdigest()
            summary = (
                f"Live Call request: schedule meeting ({args.get('date', 'TBD')} {args.get('time', '')})"
                if name == "schedule_meeting"
                else f"Live Call request: send resume to {args.get('email', 'recipient')}"
            )
            scope = resolve_account_scope()
            proposal = JarvisProposal(
                ownerId=scope.owner_id,
                tenantId=scope.tenant_id,
                source="live_voice_call",
                kind=f"voice_{name}",
                summary=summary,
                payload=payload_json,
                payloadHash=digest,
                status="pending",
                expiresAt=datetime.now(UTC) + timedelta(hours=48),
            )
            self.db.add(proposal)
            await self.db.commit()
            await self.db.refresh(proposal)
            return {
                "ok": True,
                "approvalRequired": True,
                "proposalId": proposal.id,
                "message": f"Queued '{summary}' for owner approval.",
            }

        return {"ok": False, "error": f"Unknown live-call tool: {name}"}

    async def health_check_all(self) -> dict[str, Any]:
        """Return per-provider health, secret source ('db'|'env'|'none'), and capabilities."""
        registry, fallback_cfg, active_provider, secret_statuses, _ = await self.build_context()
        health_map = await registry.health_check_all()

        secret_key_for = {
            "cartesia": "cartesia",
            "fish-audio": "fish_audio_tts",
            "murf": "murf",
            "elevenlabs": "elevenlabs",
            "openai": "openai",
            "azure": "azure_speech",
            "google": "google_tts",
        }
        out: dict[str, Any] = {}
        for name, item in health_map.items():
            skey = secret_key_for.get(name)
            st = secret_statuses.get(skey, {}) if skey else {}
            item.secret_source = st.get("source", "none") if skey else "none"
            data = asdict(item)
            out[name] = data

        return {
            "activeProvider": active_provider or "edge-tts",
            "fallbackEnabled": fallback_cfg.enabled,
            "fallbackOrder": fallback_cfg.preferred_order,
            "providers": out,
        }

    async def get_usage_stats(self) -> dict[str, Any]:
        """Return monthly usage, error counts, and Murf quota status for all providers."""
        registry, fallback_cfg, active_provider, _, settings_row = await self.build_context()
        mk = self._month_key()
        murf_cap = (
            settings_row.murfMonthlyCharCap
            if settings_row and settings_row.murfMonthlyCharCap is not None
            else 100000
        )
        reserve_murf = bool(settings_row.reserveMurfForLiveCall) if settings_row else False

        stats: dict[str, Any] = {}
        for meta in registry.list_registered():
            name = meta["name"]
            req_cnt = 0
            char_cnt = 0
            err_cnt = 0
            if self.redis is not None:
                req_raw = await redis_get_str(
                    self.redis, tenant_redis_key(None, f"jarvis:voice:usage:{name}:{mk}:req")
                )
                chr_raw = await redis_get_str(
                    self.redis, tenant_redis_key(None, f"jarvis:voice:usage:{name}:{mk}:chars")
                )
                err_raw = await redis_get_str(
                    self.redis, tenant_redis_key(None, f"jarvis:voice:usage:{name}:{mk}:err")
                )
                req_cnt = int(req_raw) if req_raw and req_raw.isdigit() else 0
                char_cnt = int(chr_raw) if chr_raw and chr_raw.isdigit() else 0
                err_cnt = int(err_raw) if err_raw and err_raw.isdigit() else 0

            stats[name] = {
                "provider": name,
                "configured": meta["configured"],
                "requestsMonth": req_cnt,
                "charactersMonth": char_cnt,
                "errorsMonth": err_cnt,
                "monthlyCharCap": murf_cap if name == "murf" else None,
                "capReached": (name == "murf" and murf_cap > 0 and char_cnt >= murf_cap),
                "reservedForLiveCall": reserve_murf if name == "murf" else False,
            }

        return {
            "month": mk,
            "activeProvider": active_provider or "edge-tts",
            "fallbackOrder": fallback_cfg.preferred_order,
            "providers": stats,
        }
