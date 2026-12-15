"""
File: stt.py
Description: Unified Speech-to-Text (STT) service with multi-provider automatic fallback
             across ElevenLabs Scribe, Fish Audio ASR, Groq Whisper, and Google Gemini.

Responsibilities:
    - Resolve DB-backed secrets (`elevenlabs`, `fish_audio_tts`, `groq`, `gemini`).
    - Honor `JarvisSettings.modelPreferences["voice"]` (`providerOverrides.stt`, `sttOrder`).
    - Execute batch transcription with fallback on 429, 402, 5xx, timeout, and network error.
    - Mint realtime streaming STT tokens (ElevenLabs Scribe v2 Realtime) for browser live calls.

Dependencies:
    - httpx
    - redis.asyncio
    - sqlalchemy.ext.asyncio
    - app.core.utils
    - app.services.secrets
    - app.services.voice.providers

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import base64
import logging
import time
from datetime import UTC, datetime
from typing import Any

import httpx
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, redis_incr, tenant_redis_key
from app.services.secrets import resolve_many_secrets
from app.services.voice.base import make_traceparent
from app.services.voice.providers.elevenlabs import ElevenLabsProvider
from app.services.voice.providers.fish_audio import FishAudioProvider
from app.services.voice.types import (
    DEFAULT_STT_ORDER,
    STTRequest,
    STTResponse,
    VoiceProviderConfig,
    VoiceProviderError,
    merge_voice_fallback_config,
    normalize_provider_name,
)

logger = logging.getLogger(__name__)

STT_SECRET_KEYS = ["elevenlabs", "fish_audio_tts", "groq", "gemini"]


class STTService:
    """Multi-provider speech-to-text orchestrator using DB-vaulted API keys."""

    def __init__(self, db: AsyncSession, redis_client: Redis | None = None) -> None:
        self.db = db
        self.redis = redis_client

    async def _record_usage(self, provider_name: str, ok: bool) -> None:
        if self.redis is None:
            return
        mk = datetime.now(UTC).strftime("%Y%m")
        suffix = "req" if ok else "err"
        await redis_incr(
            self.redis,
            tenant_redis_key(None, f"jarvis:voice:stt:{provider_name}:{mk}:{suffix}"),
            ex=60 * 60 * 24 * 45,
        )

    async def _transcribe_groq(self, api_key: str, request: STTRequest) -> STTResponse:
        t0 = time.monotonic()
        trace_id, _ = make_traceparent()
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                files={
                    "file": (
                        request.filename or "voice.webm",
                        request.audio_bytes,
                        request.content_type or "audio/webm",
                    )
                },
                data={"model": "whisper-large-v3-turbo", "response_format": "json"},
            )
        if not resp.is_success:
            raise VoiceProviderError(
                f"Groq Whisper failed (HTTP {resp.status_code})",
                provider="groq",
                status_code=resp.status_code,
                rate_limited=resp.status_code == 429,
                quota_exceeded=resp.status_code == 402,
                authentication_error=resp.status_code in (401, 403),
                retryable=resp.status_code >= 500 or resp.status_code in (402, 429),
                trace_id=trace_id,
            )
        text = str(resp.json().get("text") or "").strip()
        if not text:
            raise VoiceProviderError("Groq Whisper returned empty text.", provider="groq")
        return STTResponse(
            text=text,
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
        )

    async def _transcribe_gemini(self, api_key: str, request: STTRequest) -> STTResponse:
        t0 = time.monotonic()
        b64 = base64.b64encode(request.audio_bytes).decode("ascii")
        mime = request.content_type if request.content_type.startswith("audio/") else "audio/webm"
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"gemini-2.5-flash:generateContent?key={api_key}"
        )
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {
                            "text": "Transcribe the user's speech accurately. Return ONLY the transcript text."
                        },
                        {"inlineData": {"mimeType": mime, "data": b64}},
                    ],
                }
            ]
        }
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(url, json=body)
        if not resp.is_success:
            raise VoiceProviderError(
                f"Gemini audio transcription failed (HTTP {resp.status_code})",
                provider="gemini",
                status_code=resp.status_code,
                rate_limited=resp.status_code == 429,
                authentication_error=resp.status_code in (401, 403),
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        parts = resp.json().get("candidates", [{}])[0].get("content", {}).get("parts", [])
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
        if not text:
            raise VoiceProviderError("Gemini returned empty transcript.", provider="gemini")
        return STTResponse(
            text=text,
            provider="gemini",
            model="gemini-2.5-flash",
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
        )

    async def transcribe(self, request: STTRequest) -> STTResponse:
        """Transcribe audio with fallback: ElevenLabs Scribe -> Fish ASR -> Groq -> Gemini."""
        if not request.audio_bytes:
            raise VoiceProviderError(
                "Empty audio payload.", provider="none", status_code=400, retryable=False
            )

        settings_row = await get_jarvis_settings(self.db, create_if_missing=False)
        secrets = await resolve_many_secrets(self.db, STT_SECRET_KEYS)
        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged = merge_voice_fallback_config(raw_prefs)
        override_stt = merged["providerOverrides"].get("stt", "auto")
        req_prov = normalize_provider_name(request.provider) or (
            None if override_stt == "auto" else override_stt
        )

        order: list[str] = []
        if req_prov and req_prov != "auto":
            order.append(req_prov)
        for item in merged.get("sttOrder") or DEFAULT_STT_ORDER:
            norm = normalize_provider_name(item) or item
            if norm not in order:
                order.append(norm)

        last_err: VoiceProviderError | None = None
        attempted = 0
        for prov in order:
            try:
                if prov == "elevenlabs" and secrets.get("elevenlabs"):
                    attempted += 1
                    el = ElevenLabsProvider(
                        VoiceProviderConfig(
                            name="elevenlabs",
                            priority=1,
                            enabled=True,
                            api_key=secrets["elevenlabs"],
                            timeout_ms=int(merged.get("timeoutMs", 30000)),
                        )
                    )
                    res = await el.transcribe_audio(request)
                    res.fallback_count = attempted - 1
                    await self._record_usage("elevenlabs", True)
                    return res
                if prov == "fish-audio" and secrets.get("fish_audio_tts"):
                    attempted += 1
                    fish = FishAudioProvider(
                        VoiceProviderConfig(
                            name="fish-audio",
                            priority=2,
                            enabled=True,
                            api_key=secrets["fish_audio_tts"],
                            timeout_ms=int(merged.get("timeoutMs", 30000)),
                        )
                    )
                    res = await fish.transcribe_audio(request)
                    res.fallback_count = attempted - 1
                    await self._record_usage("fish-audio", True)
                    return res
                if prov == "groq" and secrets.get("groq"):
                    attempted += 1
                    res = await self._transcribe_groq(secrets["groq"] or "", request)
                    res.fallback_count = attempted - 1
                    await self._record_usage("groq", True)
                    return res
                if prov == "gemini" and secrets.get("gemini"):
                    attempted += 1
                    res = await self._transcribe_gemini(secrets["gemini"] or "", request)
                    res.fallback_count = attempted - 1
                    await self._record_usage("gemini", True)
                    return res
            except VoiceProviderError as exc:
                last_err = exc
                await self._record_usage(prov, False)
                logger.warning("STT provider '%s' failed: %s", prov, exc)
                if exc.authentication_error and not merged["fallbackOn"].get(
                    "authenticationError", False
                ):
                    raise
            except (httpx.HTTPError, OSError) as exc:
                last_err = VoiceProviderError(
                    f"STT {prov} network error: {exc}",
                    provider=prov,
                    network_error=True,
                    retryable=True,
                )
                await self._record_usage(prov, False)
                logger.warning("STT provider '%s' network error: %s", prov, exc)

        if last_err is not None:
            raise last_err
        raise VoiceProviderError(
            "No speech transcription API key available (configure ElevenLabs, Fish Audio, Groq, or Gemini in Settings).",
            provider="none",
            status_code=503,
            retryable=False,
        )

    async def get_realtime_stt_token(self) -> dict[str, Any]:
        """Mint single-use Scribe Realtime WS token for live browser captioning/calls."""
        secrets = await resolve_many_secrets(self.db, ["elevenlabs"])
        if secrets.get("elevenlabs"):
            el = ElevenLabsProvider(
                VoiceProviderConfig(
                    name="elevenlabs",
                    priority=1,
                    enabled=True,
                    api_key=secrets["elevenlabs"],
                )
            )
            token = await el.create_stt_realtime_token()
            return {
                "provider": "elevenlabs",
                "model": "scribe_v2_realtime",
                "token": token,
                "websocketUrl": (
                    "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
                    f"?model_id=scribe_v2_realtime&token={token}"
                ),
            }
        return {
            "provider": "browser-speech-recognition",
            "model": "web-speech-api",
            "token": "",
            "websocketUrl": "",
        }
