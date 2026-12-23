"""
File: fish_audio.py
Description: Fish Audio TTS, streaming, voice cloning, and Voice Agents adapter.

Responsibilities:
    - Synthesize and stream audio via Fish Audio HTTP TTS API (`s2.1-pro-free`, `s3-pro`, etc.).
    - Support voice listing, voice cloning, and hosted Voice Agent lifecycle.
    - Propagate W3C traceparent headers and capture `x-fish-trace-id`.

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
from datetime import UTC, datetime, timedelta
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
    STTRequest,
    STTResponse,
    TTSRequest,
    TTSResponse,
    VoiceAgentConfig,
    VoiceAgentSession,
    VoiceInfo,
    VoiceProviderError,
    VoiceProviderHealth,
)

FREE_FISH_TTS_MODEL = "s2.1-pro-free"
_LEGACY_FREE_FISH_MODELS = frozenset({"s3-pro-free"})
_FREE_MODEL_IN_ERROR = re.compile(r"s2\.1-pro-free|s3-pro-free", re.IGNORECASE)


def normalize_fish_tts_model(model: str | None, default: str = FREE_FISH_TTS_MODEL) -> str:
    """Map saved Fish Audio model ids onto the current free synthesis header."""
    raw = (model or default).strip() or default
    if raw in _LEGACY_FREE_FISH_MODELS:
        return FREE_FISH_TTS_MODEL
    return raw


def fish_free_model_from_402(body: str) -> str | None:
    """Return the free model named in a Fish Audio 402 body, if any."""
    match = _FREE_MODEL_IN_ERROR.search(body or "")
    if not match:
        return None
    return normalize_fish_tts_model(match.group(0).lower())


async def probe_fish_audio_synthesis(
    client: httpx.AsyncClient,
    api_key: str,
    *,
    base_url: str = "https://api.fish.audio",
) -> tuple[bool, str]:
    """Verify Fish Audio can synthesize with the free TTS model."""
    resp = await client.post(
        f"{base_url}/v1/tts",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": FREE_FISH_TTS_MODEL,
        },
        json={"text": "ok", "format": "mp3", "latency": "normal"},
        timeout=12.0,
    )
    if resp.is_success and resp.content and len(resp.content) > 64:
        return True, "Fish Audio free synthesis verified"
    snippet = (resp.text or "").strip()[:180]
    return False, f"HTTP {resp.status_code}: {snippet}" if snippet else f"HTTP {resp.status_code}"


class FishAudioProvider(BaseVoiceProvider):
    """Fish Audio provider supporting TTS, streaming, cloning, and Voice Agents."""

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and (self.config.api_key or self.config.agents_api_key))

    def _tts_headers(self, model: str, traceparent: str) -> dict[str, str]:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Fish Audio TTS API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        return {
            "Authorization": f"Bearer {self.config.api_key}",
            "Content-Type": "application/json",
            "model": model,
            "traceparent": traceparent,
        }

    def _agents_headers(self, traceparent: str) -> dict[str, str]:
        token = self.config.agents_api_key or self.config.api_key
        if not token:
            raise VoiceProviderError(
                "Fish Audio Agents API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        return {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "traceparent": traceparent,
        }

    def _resolve_tts_model(self, request: TTSRequest) -> str:
        return normalize_fish_tts_model(request.model or self.config.default_model)

    def _tts_payload(self, request: TTSRequest, model: str, clean: str) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "text": clean,
            "format": request.format or "mp3",
            "latency": (
                "normal"
                if model in {FREE_FISH_TTS_MODEL, "s3-pro-free"}
                else (request.latency or "normal")
            ),
        }
        voice_id = request.voice_id or self.config.default_voice_id
        if voice_id:
            payload["reference_id"] = voice_id
        if request.speed != 1.0:
            payload["prosody"] = {"speed": max(0.5, min(2.0, request.speed))}
        return payload

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        model = self._resolve_tts_model(request)
        voice_id = request.voice_id or self.config.default_voice_id
        clean = clean_speech_text(request.text, max_chars=4000)
        payload = self._tts_payload(request, model, clean)

        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/tts",
            headers=self._tts_headers(model, traceparent),
            json=payload,
            timeout=self._timeout(),
        )
        if resp.status_code == 402:
            retry_model = fish_free_model_from_402(resp.text)
            if retry_model and retry_model != model:
                model = retry_model
                payload = self._tts_payload(request, model, clean)
                resp = await client.post(
                    f"{base_url}/v1/tts",
                    headers=self._tts_headers(model, traceparent),
                    json=payload,
                    timeout=self._timeout(),
                )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

        return make_tts_response(
            audio=resp.content,
            provider=self.name,
            model=model,
            voice_id=voice_id or "default",
            started_at=t0,
            content_type="audio/mpeg" if payload["format"] == "mp3" else "audio/wav",
            trace_id=resp.headers.get("x-fish-trace-id") or trace_id,
        )

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        trace_id, traceparent = make_traceparent()
        model = self._resolve_tts_model(request)
        clean = clean_speech_text(request.text, max_chars=4000)
        payload = self._tts_payload(request, model, clean)

        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        retried = False
        while True:
            async with client.stream(
                "POST",
                f"{base_url}/v1/tts",
                headers=self._tts_headers(model, traceparent),
                json=payload,
                timeout=self._timeout(),
            ) as resp:
                if not resp.is_success:
                    await resp.aread()
                    retry_model = (
                        fish_free_model_from_402(resp.text) if resp.status_code == 402 else None
                    )
                    if retry_model and retry_model != model and not retried:
                        model = retry_model
                        payload = self._tts_payload(request, model, clean)
                        retried = True
                        continue
                    raise self._classify_response_error(resp, trace_id=trace_id)
                async for chunk in resp.aiter_bytes():
                    if chunk:
                        yield chunk
                return

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        _, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/model",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "traceparent": traceparent,
            },
            params={"page_size": 25},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        items = resp.json().get("items", []) if isinstance(resp.json(), dict) else []
        voices: list[VoiceInfo] = []
        for item in items:
            if isinstance(item, dict) and item.get("_id"):
                voices.append(
                    VoiceInfo(
                        id=str(item["_id"]),
                        name=str(item.get("title") or item["_id"]),
                        provider=self.name,
                        language=",".join(item.get("languages", ["en"]))
                        if isinstance(item.get("languages"), list)
                        else "en",
                        gender=item.get("gender") if isinstance(item.get("gender"), str) else None,
                        cloned=item.get("visibility") == "private",
                    )
                )
        return voices

    async def create_voice_clone(
        self,
        name: str,
        reference_audio: bytes,
        *,
        description: str | None = None,
    ) -> str:
        if not self.config.api_key:
            raise VoiceProviderError(
                "Fish Audio TTS key required for voice cloning.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/model",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "traceparent": traceparent,
            },
            data={
                "title": name,
                "description": description or f"JARVIS voice clone: {name}",
                "type": "tts",
                "train_mode": "fast",
                "visibility": "private",
            },
            files={"voices": ("reference.wav", reference_audio, "audio/wav")},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        data = resp.json()
        return str(data.get("_id") or data.get("id") or "")

    async def delete_voice(self, voice_id: str) -> None:
        if not self.config.api_key:
            return
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.delete(
            f"{base_url}/model/{voice_id}",
            headers={"Authorization": f"Bearer {self.config.api_key}"},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)

    async def list_voice_agents(self) -> list[dict[str, Any]]:
        """List Fish Audio voice agents (`GET /v1/agent/agents`)."""
        token = self.config.agents_api_key or self.config.api_key
        if not token:
            return []
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/agent/agents",
            headers={
                "Authorization": f"Bearer {token}",
                "traceparent": traceparent,
            },
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        raw = resp.json()
        items = (
            raw
            if isinstance(raw, list)
            else raw.get("items") or raw.get("agents") or raw.get("data") or []
        )
        out: list[dict[str, Any]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            aid = str(item.get("agent_id") or item.get("id") or "").strip()
            if not aid or item.get("status") == "archived":
                continue
            out.append(
                {
                    "agent_id": aid,
                    "name": str(item.get("name") or aid),
                    "status": str(item.get("status") or "active"),
                    "publication_state": str(item.get("publication_state") or "live"),
                }
            )
        return out

    async def create_voice_agent(self, config: VoiceAgentConfig) -> str:
        """Create and publish a Fish Audio voice agent (`POST /v1/agent/agents`)."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        agent_cfg: dict[str, Any] = {
            "prompt": {"system_prompt": config.system_prompt},
        }
        voice_id = config.voice_id or self.config.default_voice_id
        if voice_id:
            agent_cfg["voice"] = {"voice_id": voice_id}
        payload: dict[str, Any] = {
            "name": config.name,
            "config": agent_cfg,
        }
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/agent/agents",
            headers=self._agents_headers(traceparent),
            json=payload,
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        data = resp.json()
        agent_id = str(data.get("agent_id") or data.get("id") or "").strip()
        if agent_id:
            await self.publish_voice_agent(agent_id)
        return agent_id

    async def publish_voice_agent(self, agent_id: str) -> None:
        """Publish a Fish Audio draft agent (`POST /v1/agent/agents/{id}/publish`)."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/agent/agents/{agent_id}/publish",
            headers=self._agents_headers(traceparent),
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

    async def create_agent_session(self, agent_id: str) -> VoiceAgentSession:
        """Create a Fish Audio conversation session (`POST /v1/agent/sessions`)."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/agent/sessions",
            headers=self._agents_headers(traceparent),
            json={"agent_id": agent_id},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        data = resp.json()
        expires_at = str(
            data.get("expires_at") or (datetime.now(UTC) + timedelta(minutes=5)).isoformat()
        )
        return VoiceAgentSession(
            session_id=str(data.get("session_id") or data.get("id") or ""),
            agent_id=agent_id,
            provider=self.name,
            token=str(data.get("token") or data.get("access_token") or ""),
            expires_at=expires_at,
            websocket_url=data.get("websocket_url") or "wss://api.fish.audio/v1/tts/live",
        )

    async def transcribe_audio(self, request: STTRequest) -> STTResponse:
        """Transcribe audio via Fish Audio ASR (`/v1/asr`)."""
        if not self.config.api_key:
            raise VoiceProviderError(
                "Fish Audio TTS API key is not configured for ASR.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.fish.audio"
        data: dict[str, str] = {}
        if request.language:
            data["language"] = request.language
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/asr",
            headers={
                "Authorization": f"Bearer {self.config.api_key}",
                "traceparent": traceparent,
            },
            data=data,
            files={
                "audio": (
                    request.filename or "voice.webm",
                    request.audio_bytes,
                    request.content_type or "audio/webm",
                )
            },
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        payload = resp.json()
        text = str(payload.get("text") or "").strip()
        if not text:
            raise VoiceProviderError(
                "Fish Audio ASR returned empty transcript.",
                provider=self.name,
                retryable=True,
                trace_id=trace_id,
            )
        return STTResponse(
            text=text,
            provider=self.name,
            model="fish-asr",
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
        )

    async def health_check(self) -> VoiceProviderHealth:
        t0 = time.monotonic()
        if not self.is_configured:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=False,
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                detail="Fish Audio key not saved in Admin Vault or .env",
            )
        token = self.config.api_key or self.config.agents_api_key
        base_url = self.config.base_url or "https://api.fish.audio"
        try:
            client = get_http_client()
            r = await client.get(
                f"{base_url}/wallet/self/api-credit",
                headers={"Authorization": f"Bearer {token}"},
                timeout=5.0,
            )
            if r.status_code in (404, 405):
                r = await client.get(
                    f"{base_url}/model",
                    headers={"Authorization": f"Bearer {token}"},
                    params={"page_size": 1},
                    timeout=5.0,
                )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=r.is_success,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                detail="Fish Audio API reachable" if r.is_success else f"HTTP {r.status_code}",
            )
        except httpx.HTTPError as exc:
            return VoiceProviderHealth(
                provider=self.name,
                healthy=False,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                detail=f"Network error: {exc}",
            )
