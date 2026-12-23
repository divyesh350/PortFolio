"""
File: google_tts.py
Description: Google Cloud Text-to-Speech (WaveNet / Studio / Neural2) adapter.

Responsibilities:
    - Synthesize MP3 audio via Google Cloud Text-to-Speech REST API using DB-saved API key.
    - Decode base64 `audioContent` and list English voices.

Dependencies:
    - httpx
    - app.services.voice.base
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import base64
import time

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


class GoogleCloudTTSProvider(BaseVoiceProvider):
    """Google Cloud Text-to-Speech REST API adapter."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and self.config.api_key)

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Google Cloud TTS API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        voice_id = request.voice_id or self.config.default_voice_id or "en-US-Standard-C"
        lang_code = "-".join(voice_id.split("-")[:2]) if "-" in voice_id else "en-US"
        clean = clean_speech_text(request.text, max_chars=4000)

        base_url = self.config.base_url or "https://texttospeech.googleapis.com"
        payload = {
            "input": {"text": clean},
            "voice": {"languageCode": lang_code, "name": voice_id},
            "audioConfig": {
                "audioEncoding": "MP3",
                "speakingRate": max(0.25, min(4.0, request.speed)),
            },
        }
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/text:synthesize",
            headers={
                "x-goog-api-key": self.config.api_key,
                "Content-Type": "application/json",
                "traceparent": traceparent,
            },
            json=payload,
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

        b64_audio = resp.json().get("audioContent")
        if not b64_audio:
            raise VoiceProviderError(
                "Google Cloud TTS returned empty audioContent.",
                provider=self.name,
                retryable=True,
                trace_id=trace_id,
            )

        return make_tts_response(
            audio=base64.b64decode(b64_audio),
            provider=self.name,
            model=request.model or self.config.default_model or "standard",
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg",
            trace_id=trace_id,
        )

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        base_url = self.config.base_url or "https://texttospeech.googleapis.com"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/voices",
            headers={"x-goog-api-key": self.config.api_key},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        items = resp.json().get("voices", [])
        return [
            VoiceInfo(
                id=str(v["name"]),
                name=str(v["name"]),
                provider=self.name,
                language=str((v.get("languageCodes") or ["en-US"])[0]),
                gender=v.get("ssmlGender"),
            )
            for v in items
            if isinstance(v, dict) and v.get("name")
        ][:40]

    async def health_check(self) -> VoiceProviderHealth:
        t0 = time.monotonic()
        if not self.is_configured:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=False,
                detail="Google Cloud TTS key not saved in Admin Vault or .env",
            )
        base_url = self.config.base_url or "https://texttospeech.googleapis.com"
        try:
            client = get_http_client()
            r = await client.get(
                f"{base_url}/v1/voices",
                headers={"x-goog-api-key": self.config.api_key or ""},
                params={"languageCode": "en-US"},
                timeout=5.0,
            )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=r.is_success,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                detail="Google Cloud TTS ready" if r.is_success else f"HTTP {r.status_code}",
            )
        except httpx.HTTPError as exc:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                detail=f"Network error: {exc}",
            )
