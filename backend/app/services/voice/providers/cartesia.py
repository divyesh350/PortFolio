"""Cartesia Sonic MP3 HTTP streaming (API version 2026-08-14)."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from typing import Any

from app.core.utils import get_http_client
from app.services.voice.base import BaseVoiceProvider, clean_speech_text, make_tts_response
from app.services.voice.types import TTSRequest, TTSResponse, VoiceProviderError


class CartesiaVoiceProvider(BaseVoiceProvider):
    """Use the bytes endpoint so existing MP3 browser playback remains compatible."""

    def _auth_header(self) -> str:
        key = (self.config.api_key or "").strip()
        if key.lower().startswith("bearer "):
            return key
        return f"Bearer {key}"

    def _payload(self, request: TTSRequest) -> dict[str, Any]:
        return {
            "model_id": request.model or self.config.default_model,
            "transcript": clean_speech_text(request.text, max_chars=3000),
            "voice": request.voice_id or self.config.default_voice_id,
            "output_format": {"container": "mp3", "sample_rate": 44100, "bit_rate": 128000},
            "generation_config": {"speed": request.speed},
        }

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Cartesia key missing", provider=self.name, authentication_error=True
            )
        async with get_http_client().stream(
            "POST",
            "https://api.cartesia.ai/tts/bytes",
            headers={
                "Authorization": self._auth_header(),
                "Cartesia-Version": "2026-08-14",
            },
            json=self._payload(request),
            timeout=self._timeout(),
        ) as response:
            if not response.is_success:
                await response.aread()
                raise self._classify_response_error(response)
            async for chunk in response.aiter_bytes():
                if chunk:
                    yield chunk

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        started = time.monotonic()
        audio = b"".join([chunk async for chunk in self.stream_synthesize(request)])
        return make_tts_response(
            audio=audio,
            provider=self.name,
            model=request.model or self.config.default_model,
            voice_id=request.voice_id or self.config.default_voice_id,
            started_at=started,
            content_type="audio/mpeg",
        )
