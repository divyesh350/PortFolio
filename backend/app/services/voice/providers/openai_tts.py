"""
File: openai_tts.py
Description: OpenAI Audio Speech (`tts-1`, `tts-1-hd`, `gpt-4o-mini-tts`) adapter.

Responsibilities:
    - Synthesize and stream MP3/WAV audio via OpenAI `/v1/audio/speech`.
    - Expose built-in OpenAI voices (`alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`).
    - Reuse the encrypted `openai` key from Admin DB Vault.

Dependencies:
    - httpx
    - app.services.voice.base
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.core.utils import get_http_client
from app.services.voice.base import (
    BaseVoiceProvider,
    clean_speech_text,
    make_traceparent,
    make_tts_response,
)
from app.services.voice.types import (
    TTSRequest,
    TTSResponse,
    VoiceInfo,
    VoiceProviderError,
    VoiceProviderHealth,
)

OPENAI_VOICES = ("alloy", "echo", "fable", "onyx", "nova", "shimmer")


class OpenAITTSProvider(BaseVoiceProvider):
    """OpenAI `/v1/audio/speech` TTS provider."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and self.config.api_key)

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        if not self.config.api_key:
            raise VoiceProviderError(
                "OpenAI API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "tts-1"
        voice_id = request.voice_id or self.config.default_voice_id or "nova"
        if voice_id not in OPENAI_VOICES:
            voice_id = "nova"
        clean = clean_speech_text(request.text, max_chars=4096)

        base_url = self.config.base_url or "https://api.openai.com"
        payload: dict[str, Any] = {
            "model": model,
            "input": clean,
            "voice": voice_id,
            "response_format": request.format
            if request.format in ("mp3", "wav", "opus")
            else "mp3",
            "speed": max(0.25, min(4.0, request.speed)),
        }
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/audio/speech",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "Content-Type": "application/json",
                "traceparent": traceparent,
            },
            json=payload,
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

        return make_tts_response(
            audio=resp.content,
            provider=self.name,
            model=model,
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg" if payload["response_format"] == "mp3" else "audio/wav",
            trace_id=trace_id,
        )

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        if not self.config.api_key:
            raise VoiceProviderError(
                "OpenAI API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "tts-1"
        voice_id = request.voice_id or self.config.default_voice_id or "nova"
        if voice_id not in OPENAI_VOICES:
            voice_id = "nova"
        clean = clean_speech_text(request.text, max_chars=4096)

        base_url = self.config.base_url or "https://api.openai.com"
        client = get_http_client()
        async with client.stream(
            "POST",
            f"{base_url}/v1/audio/speech",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "Content-Type": "application/json",
                "traceparent": traceparent,
            },
            json={"model": model, "input": clean, "voice": voice_id, "response_format": "mp3"},
            timeout=self._timeout(),
        ) as resp:
            if not resp.is_success:
                await resp.aread()
                raise self._classify_response_error(resp, trace_id=trace_id)
            async for chunk in resp.aiter_bytes(chunk_size=8192):
                if chunk:
                    yield chunk

    async def list_voices(self) -> list[VoiceInfo]:
        return [
            VoiceInfo(
                id=v,
                name=v.capitalize(),
                provider=self.name,
                language="en-US",
                gender="female"
                if v in ("nova", "shimmer")
                else "male"
                if v in ("onyx", "echo")
                else None,
            )
            for v in OPENAI_VOICES
        ]

    async def health_check(self) -> VoiceProviderHealth:
        t0 = time.monotonic()
        if not self.is_configured:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=False,
                supports_streaming=True,
                detail="OpenAI key not saved in Admin Vault or .env",
            )
        base_url = self.config.base_url or "https://api.openai.com"
        try:
            client = get_http_client()
            r = await client.get(
                f"{base_url}/v1/models",
                headers={"Authorization": f"Bearer {self.config.api_key or ''}"},
                timeout=5.0,
            )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=r.is_success,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                detail="OpenAI TTS ready" if r.is_success else f"HTTP {r.status_code}",
            )
        except httpx.HTTPError as exc:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                detail=f"Network error: {exc}",
            )
