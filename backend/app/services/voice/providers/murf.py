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

import re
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

_MURF_VOICE_RE = re.compile(r"^[a-z]{2}-[A-Z]{2}-[a-z0-9-]+$", re.IGNORECASE)
_NON_MURF_VOICE_RE = re.compile(
    r"(?:Neural|Standard|Wavenet)$",
    re.IGNORECASE,
)
_STREAM_FALLBACK_STATUSES = frozenset({400, 404, 405, 422})


def _resolve_murf_voice_id(raw: str | None, default: str) -> str:
    candidate = (raw or default or "en-US-ken").strip()
    if _NON_MURF_VOICE_RE.search(candidate):
        candidate = (default or "en-US-ken").strip()
    if _MURF_VOICE_RE.fullmatch(candidate) and not _NON_MURF_VOICE_RE.search(candidate):
        return candidate
    fallback = (default or "en-US-ken").strip()
    if _MURF_VOICE_RE.fullmatch(fallback):
        return fallback
    return "en-US-ken"


def _murf_error_snippet(response: httpx.Response, *, max_len: int = 200) -> str:
    try:
        data = response.json()
        if isinstance(data, dict):
            for key in ("message", "error", "detail", "errorMessage"):
                val = data.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()[:max_len]
    except ValueError:
        pass
    text = (response.text or "").strip()
    return text[:max_len] if text else f"HTTP {response.status_code}"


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
        if str(model).lower() in ("falcon", "falcon-2.1"):
            model = "GEN2"
        default_voice = self.config.default_voice_id or "en-US-ken"
        voice_id = _resolve_murf_voice_id(request.voice_id, default_voice)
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

        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/speech/generate",
            headers={
                "api-key": self.config.api_key or "",
                "Content-Type": "application/json",
                "traceparent": traceparent,
            },
            json=payload,
            timeout=self._timeout(),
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
            audio_resp = await client.get(str(audio_url), timeout=self._timeout())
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
        default_voice = self.config.default_voice_id or "en-US-ken"
        voice_id = _resolve_murf_voice_id(request.voice_id, default_voice)
        clean = clean_speech_text(request.text, max_chars=3000)

        base_url = self.config.base_url or "https://api.murf.ai"
        stream_model = "falcon-2.1"
        req_model = (request.model or self.config.default_model or "").upper()
        if req_model in ("FALCON", "FALCON-2.1"):
            stream_model = "falcon-2.1"
        payload: dict[str, Any] = {
            "voiceId": voice_id,
            "text": clean,
            "format": "MP3",
            "model": stream_model,
        }
        client = get_http_client()
        async with client.stream(
            "POST",
            "https://in.api.murf.ai/v1/speech/stream"
            if base_url == "https://api.murf.ai"
            else f"{base_url}/v1/speech/stream",
            headers={
                "api-key": self.config.api_key or "",
                "Content-Type": "application/json",
                "traceparent": traceparent,
            },
            json=payload,
            timeout=self._timeout(),
        ) as resp:
            if not resp.is_success:
                await resp.aread()
                if resp.status_code in _STREAM_FALLBACK_STATUSES:
                    full = await self.synthesize(request)
                    if full.audio:
                        yield full.audio
                    return
                raise self._classify_response_error(resp, trace_id=trace_id)
            async for chunk in resp.aiter_bytes():
                if chunk:
                    yield chunk

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        base_url = self.config.base_url or "https://api.murf.ai"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/speech/voices",
            headers={"api-key": self.config.api_key},
            timeout=self._timeout(),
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
            client = get_http_client()
            r = await client.get(
                f"{base_url}/v1/speech/voices",
                headers={"api-key": self.config.api_key or ""},
                timeout=5.0,
            )
            detail = (
                "Murf AI voices verified"
                if r.is_success
                else f"Murf API error ({r.status_code}): {_murf_error_snippet(r)}"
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
                detail=detail,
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
