"""
File: azure.py
Description: Azure Cognitive Services Neural Speech TTS provider adapter.

Responsibilities:
    - Synthesize neural speech via Azure TTS REST API using DB-stored subscription key
      and region (`azure_speech`, `azure_speech_region`).
    - Escape SSML safely and support voice listing and health checks.

Dependencies:
    - httpx
    - app.services.voice.base
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import html
import time

import httpx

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


class AzureSpeechProvider(BaseVoiceProvider):
    """Azure Cognitive Services Speech TTS adapter."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and self.config.api_key)

    def _region(self) -> str:
        return (self.config.region or "eastus").strip() or "eastus"

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Azure Speech key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        region = self._region()
        voice_id = request.voice_id or self.config.default_voice_id or "en-US-GuyNeural"
        clean = html.escape(clean_speech_text(request.text, max_chars=3000))
        rate_pct = int((max(0.5, min(2.0, request.speed)) - 1.0) * 100)
        rate_attr = f"{rate_pct:+d}%"
        ssml = (
            "<speak version='1.0' xml:lang='en-US'>"
            f"<voice name='{html.escape(voice_id)}'>"
            f"<prosody rate='{rate_attr}'>{clean}</prosody>"
            "</voice></speak>"
        )

        async with httpx.AsyncClient(timeout=self._timeout()) as client:
            resp = await client.post(
                f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
                headers={
                    "Ocp-Apim-Subscription-Key": self.config.api_key,
                    "Content-Type": "application/ssml+xml",
                    "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
                    "User-Agent": "jarvis-voice-provider",
                    "traceparent": traceparent,
                },
                content=ssml.encode("utf-8"),
            )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

        return make_tts_response(
            audio=resp.content,
            provider=self.name,
            model="neural",
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg",
            trace_id=trace_id,
        )

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        region = self._region()
        async with httpx.AsyncClient(timeout=self._timeout()) as client:
            resp = await client.get(
                f"https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list",
                headers={"Ocp-Apim-Subscription-Key": self.config.api_key},
            )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        items = resp.json()
        if not isinstance(items, list):
            return []
        return [
            VoiceInfo(
                id=str(v["ShortName"]),
                name=str(v.get("DisplayName") or v["ShortName"]),
                provider=self.name,
                language=str(v.get("Locale") or "en-US"),
                gender=v.get("Gender"),
            )
            for v in items
            if isinstance(v, dict)
            and v.get("ShortName")
            and str(v.get("Locale", "")).startswith("en-")
        ][:40]

    async def health_check(self) -> VoiceProviderHealth:
        t0 = time.monotonic()
        if not self.is_configured:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=False,
                detail="Azure Speech key not saved in Admin Vault or .env",
            )
        region = self._region()
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(
                    f"https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list",
                    headers={"Ocp-Apim-Subscription-Key": self.config.api_key or ""},
                )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=r.is_success,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                detail=f"Azure Speech ({region}) ready"
                if r.is_success
                else f"HTTP {r.status_code}",
            )
        except httpx.HTTPError as exc:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                detail=f"Network error: {exc}",
            )
