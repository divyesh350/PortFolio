"""
File: murf.py
Description: Murf AI studio TTS provider adapter with monthly character cap
             and live-call reservation guardrails.

Responsibilities:
    - Synthesize studio MP3 audio via Murf `/v1/speech/generate` & `/v1/speech/stream`.
    - List available Murf voices via `/v1/speech/voices`.
    - Enforce `murfMonthlyCharCap` and `reserveMurfForLiveCall` from JarvisSettings.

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


class MurfVoiceProvider(BaseVoiceProvider):
    """Murf AI TTS provider honoring monthly quota caps and live-call reservation."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and self.config.api_key)

    def _check_policy_guardrails(self, request: TTSRequest) -> None:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Murf API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        reserve_live = bool(self.config.extra.get("reserve_for_live_call", False))
        if reserve_live and not request.is_live_call and request.use_case != "realtime":
            raise VoiceProviderError(
                "Murf AI reserved for live calls only (reserveMurfForLiveCall=true).",
                provider=self.name,
                quota_exceeded=True,
                retryable=True,
            )

        char_cap = self.config.extra.get("monthly_char_cap")
        used_chars = int(self.config.extra.get("monthly_chars_used", 0))
        if isinstance(char_cap, int) and char_cap > 0 and used_chars + len(request.text) > char_cap:
            raise VoiceProviderError(
                f"Murf monthly character cap reached ({used_chars}/{char_cap}).",
                provider=self.name,
                quota_exceeded=True,
                retryable=True,
            )

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        self._check_policy_guardrails(request)
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "GEN2"
        voice_id = request.voice_id or self.config.default_voice_id or "en-US-ken"
        clean = clean_speech_text(request.text, max_chars=3000)

        base_url = self.config.base_url or "https://api.murf.ai"
        payload: dict[str, Any] = {
            "voiceId": voice_id,
            "text": clean,
            "format": "MP3",
            "modelVersion": model,
            "encodeAsBase64": False,
        }
        if request.speed != 1.0:
            # Murf rate ranges -50..50 percentage
            payload["rate"] = max(-50, min(50, int((request.speed - 1.0) * 50)))

        async with httpx.AsyncClient(timeout=self._timeout()) as client:
            resp = await client.post(
                f"{base_url}/v1/speech/generate",
                headers={
                    "api-key": self.config.api_key or "",
                    "Content-Type": "application/json",
                    "traceparent": traceparent,
                },
                json=payload,
            )
            if not resp.is_success:
                raise self._classify_response_error(resp, trace_id=trace_id)

            content_type = resp.headers.get("content-type", "")
            if "application/json" in content_type:
                data = resp.json()
                audio_url = data.get("audioFile")
                if not audio_url:
                    raise VoiceProviderError(
                        "Murf API returned JSON without audioFile URL.",
                        provider=self.name,
                        retryable=True,
                        trace_id=trace_id,
                    )
                audio_resp = await client.get(str(audio_url))
                if not audio_resp.is_success:
                    raise self._classify_response_error(audio_resp, trace_id=trace_id)
                audio_bytes = audio_resp.content
            else:
                audio_bytes = resp.content

        return make_tts_response(
            audio=audio_bytes,
            provider=self.name,
            model=model,
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg",
            trace_id=trace_id,
        )

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        self._check_policy_guardrails(request)
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "GEN2"
        voice_id = request.voice_id or self.config.default_voice_id or "en-US-ken"
        clean = clean_speech_text(request.text, max_chars=3000)

        base_url = self.config.base_url or "https://api.murf.ai"
        payload: dict[str, Any] = {
            "voiceId": voice_id,
            "text": clean,
            "format": "MP3",
            "model": model,
        }
        async with (
            httpx.AsyncClient(timeout=self._timeout()) as client,
            client.stream(
                "POST",
                f"{base_url}/v1/speech/stream",
                headers={
                    "api-key": self.config.api_key or "",
                    "Content-Type": "application/json",
                    "traceparent": traceparent,
                },
                json=payload,
            ) as resp,
        ):
            if not resp.is_success:
                await resp.aread()
                # Fall back to standard generate endpoint if stream endpoint unavailable
                if resp.status_code in (404, 405):
                    full = await self.synthesize(request)
                    yield full.audio
                    return
                raise self._classify_response_error(resp, trace_id=trace_id)
            async for chunk in resp.aiter_bytes(chunk_size=8192):
                if chunk:
                    yield chunk

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        base_url = self.config.base_url or "https://api.murf.ai"
        async with httpx.AsyncClient(timeout=self._timeout()) as client:
            resp = await client.get(
                f"{base_url}/v1/speech/voices",
                headers={"api-key": self.config.api_key},
            )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        raw = resp.json()
        items = raw if isinstance(raw, list) else raw.get("voices", [])
        return [
            VoiceInfo(
                id=str(v.get("voiceId") or v.get("id") or ""),
                name=str(v.get("displayName") or v.get("voiceId") or "Murf Voice"),
                provider=self.name,
                language=str(v.get("locale") or "en-US"),
                gender=v.get("gender"),
            )
            for v in items
            if isinstance(v, dict) and (v.get("voiceId") or v.get("id"))
        ][:40]

    async def health_check(self) -> VoiceProviderHealth:
        t0 = time.monotonic()
        if not self.is_configured:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=False,
                supports_streaming=True,
                supports_realtime=False,
                supports_voice_cloning=False,
                supports_voice_agents=False,
                detail="Murf API key not saved in Admin Vault or .env",
            )
        base_url = self.config.base_url or "https://api.murf.ai"
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(
                    f"{base_url}/v1/speech/voices",
                    headers={"api-key": self.config.api_key or ""},
                )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=r.is_success,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                supports_realtime=False,
                supports_voice_cloning=False,
                supports_voice_agents=False,
                detail="Murf AI voices verified" if r.is_success else f"HTTP {r.status_code}",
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
