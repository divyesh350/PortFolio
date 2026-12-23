"""
File: edge.py
Description: Free Microsoft Edge TTS provider adapter (no API key required).

Responsibilities:
    - Synthesize and stream MP3 speech via `edge-tts` (`edge_tts.Communicate`).
    - Serve as the zero-config, zero-cost server fallback provider.

Dependencies:
    - edge_tts
    - app.services.voice.base
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import io
import time
from collections.abc import AsyncIterator

import edge_tts

from app.services.voice.base import BaseVoiceProvider, clean_speech_text, make_tts_response
from app.services.voice.types import (
    TTSRequest,
    TTSResponse,
    VoiceInfo,
    VoiceProviderError,
    VoiceProviderHealth,
)

COMMON_EDGE_VOICES = (
    ("en-US-ChristopherNeural", "Christopher (US Male)", "en-US", "Male"),
    ("en-US-GuyNeural", "Guy (US Male)", "en-US", "Male"),
    ("en-US-JennyNeural", "Jenny (US Female)", "en-US", "Female"),
    ("en-US-AriaNeural", "Aria (US Female)", "en-US", "Female"),
    ("en-US-DavisNeural", "Davis (US Male)", "en-US", "Male"),
    ("en-US-JaneNeural", "Jane (US Female)", "en-US", "Female"),
    ("en-GB-RyanNeural", "Ryan (UK Male)", "en-GB", "Male"),
    ("en-GB-SoniaNeural", "Sonia (UK Female)", "en-GB", "Female"),
    ("en-IN-PrabhatNeural", "Prabhat (IN Male)", "en-IN", "Male"),
    ("en-IN-NeerjaNeural", "Neerja (IN Female)", "en-IN", "Female"),
    ("en-IN-NeerjaExpressiveNeural", "Neerja Expressive (IN Female)", "en-IN", "Female"),
    ("hi-IN-MadhurNeural", "Madhur (Hindi Male)", "hi-IN", "Male"),
    ("gu-IN-DhwaniNeural", "Dhwani (Gujarati Female)", "gu-IN", "Female"),
    ("hi-IN-SwaraNeural", "Swara (Hindi Female)", "hi-IN", "Female"),
)


class EdgeTTSProvider(BaseVoiceProvider):
    """Free Microsoft Edge TTS provider requiring no API keys."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled)

    def _rate_str(self, speed: float) -> str:
        pct = int((max(0.5, min(2.0, speed)) - 1.0) * 100)
        return f"{pct:+d}%"

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        t0 = time.monotonic()
        voice_id = request.voice_id or self.config.default_voice_id or "en-IN-NeerjaNeural"
        clean = clean_speech_text(request.text, max_chars=2400)
        try:
            comm = edge_tts.Communicate(clean, voice_id, rate=self._rate_str(request.speed))
            buf = io.BytesIO()
            async for chunk in comm.stream():
                if chunk.get("type") == "audio" and chunk.get("data"):
                    buf.write(chunk["data"])
            audio = buf.getvalue()
        except Exception as exc:
            raise VoiceProviderError(
                f"Edge TTS synthesis failed: {exc}",
                provider=self.name,
                retryable=True,
                network_error=True,
            ) from exc

        if not audio:
            raise VoiceProviderError(
                "Edge TTS returned empty audio stream.",
                provider=self.name,
                retryable=True,
            )

        return make_tts_response(
            audio=audio,
            provider=self.name,
            model="edge",
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg",
        )

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        voice_id = request.voice_id or self.config.default_voice_id or "en-IN-NeerjaNeural"
        clean = clean_speech_text(request.text, max_chars=2400)
        try:
            comm = edge_tts.Communicate(clean, voice_id, rate=self._rate_str(request.speed))
            async for chunk in comm.stream():
                if chunk.get("type") == "audio" and chunk.get("data"):
                    yield chunk["data"]
        except Exception as exc:
            raise VoiceProviderError(
                f"Edge TTS stream failed: {exc}",
                provider=self.name,
                retryable=True,
                network_error=True,
            ) from exc

    async def list_voices(self) -> list[VoiceInfo]:
        return [
            VoiceInfo(id=vid, name=label, provider=self.name, language=lang, gender=gender)
            for vid, label, lang, gender in COMMON_EDGE_VOICES
        ]

    async def health_check(self) -> VoiceProviderHealth:
        return VoiceProviderHealth(
            provider=self.name,
            healthy=True,
            configured=True,
            secret_source="none",
            latency_ms=1,
            supports_streaming=True,
            detail="Edge TTS ready (no API key required)",
        )
