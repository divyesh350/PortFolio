"""
File: elevenlabs.py
Description: ElevenLabs TTS, streaming, voice cloning, ElevenAgents (ConvAI),
             Scribe STT, and single-use realtime token provider adapter.

Responsibilities:
    - Synthesize and stream audio via ElevenLabs `/v1/text-to-speech/{voice_id}`.
    - List voices and clone voices via `/v1/voices/add`.
    - Create & manage ElevenAgents (`/v1/convai/agents/create`) and mint signed URLs
      (`/v1/convai/conversation/get-signed-url`) for browser live calls.
    - Mint single-use tokens (`/v1/single-use-token/realtime_scribe`) and run batch
      Scribe STT (`/v1/speech-to-text`).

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
from app.services.voice.speech_locale import (
    elevenlabs_agent_language,
    is_plausible_elevenlabs_voice_id,
)
from app.services.voice.types import (
    RealtimeTokenResponse,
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


def _parse_elevenlabs_error(resp: httpx.Response) -> tuple[str, str]:
    try:
        body = resp.json()
        detail = body.get("detail") if isinstance(body, dict) else None
        if isinstance(detail, dict):
            return str(detail.get("status") or ""), str(detail.get("message") or "")
        if isinstance(detail, str):
            return "", detail
    except ValueError:
        pass
    return "", (resp.text or "").strip()[:160]


async def probe_elevenlabs_key(
    client: httpx.AsyncClient,
    api_key: str,
    *,
    base_url: str = "https://api.elevenlabs.io",
) -> tuple[bool, str]:
    """Verify an ElevenLabs API key, handling scoped keys without `user_read`."""
    hdrs = {"xi-api-key": api_key}
    r = await client.get(f"{base_url}/v1/user", headers=hdrs, timeout=8.0)
    if r.is_success:
        return True, "ElevenLabs key verified"

    status, message = _parse_elevenlabs_error(r)
    if r.status_code in (401, 403) and (
        status == "missing_permissions" or "missing the permission" in message.lower()
    ):
        for ep, label in (
            ("/v1/models", "ElevenLabs key verified (scoped; models readable)"),
            ("/v1/voices", "ElevenLabs key verified (scoped; voices readable)"),
        ):
            alt = await client.get(f"{base_url}{ep}", headers=hdrs, timeout=8.0)
            if alt.is_success:
                return True, label
            alt_status, alt_msg = _parse_elevenlabs_error(alt)
            if alt.status_code in (401, 403) and (
                alt_status == "missing_permissions" or "missing the permission" in alt_msg.lower()
            ):
                continue
            return (
                False,
                f"HTTP {alt.status_code}: {alt_msg}" if alt_msg else f"HTTP {alt.status_code}",
            )
        return True, "ElevenLabs key authenticated (TTS-only scope; user_read disabled)"

    return False, f"HTTP {r.status_code}: {message}" if message else f"HTTP {r.status_code}"


_ELEVENLABS_ACCOUNT_VOICE_CATEGORIES = frozenset({"cloned", "generated", "professional"})
_ELEVENLABS_LIBRARY_VOICE_IDS = frozenset({"21m00Tcm4TlvDq8ikWAM"})


async def _elevenlabs_probe_voice_ids(
    client: httpx.AsyncClient,
    api_key: str,
    *,
    base_url: str,
) -> list[str]:
    resp = await client.get(
        f"{base_url}/v1/voices",
        headers={"xi-api-key": api_key},
        timeout=8.0,
    )
    if not resp.is_success:
        return []
    items = resp.json().get("voices", []) if isinstance(resp.json(), dict) else []
    preferred: list[str] = []
    rest: list[str] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        voice_id = str(item.get("voice_id") or "").strip()
        if not voice_id:
            continue
        category = str(item.get("category") or "").strip().lower()
        if category in _ELEVENLABS_ACCOUNT_VOICE_CATEGORIES:
            preferred.append(voice_id)
        elif voice_id not in _ELEVENLABS_LIBRARY_VOICE_IDS:
            rest.append(voice_id)
    ordered = preferred + rest
    if not ordered:
        ordered = ["21m00Tcm4TlvDq8ikWAM"]
    return ordered


async def probe_elevenlabs_synthesis(
    client: httpx.AsyncClient,
    api_key: str,
    *,
    base_url: str = "https://api.elevenlabs.io",
) -> tuple[bool, str]:
    """Verify text-to-speech works with a voice this key can actually use."""
    hdrs = {"xi-api-key": api_key, "Content-Type": "application/json"}
    voice_ids = await _elevenlabs_probe_voice_ids(client, api_key, base_url=base_url)
    last_status = 0
    last_message = ""
    library_blocked = False
    for voice_id in voice_ids[:8]:
        try:
            synth = await client.post(
                f"{base_url}/v1/text-to-speech/{voice_id}",
                headers=hdrs,
                params={"output_format": "mp3_44100_128"},
                json={"text": "ok", "model_id": "eleven_turbo_v2_5"},
                timeout=12.0,
            )
        except httpx.HTTPError as exc:
            last_status = 0
            last_message = type(exc).__name__
            continue
        if synth.is_success and synth.content and len(synth.content) > 256:
            return True, "ElevenLabs synthesis verified"
        status, message = _parse_elevenlabs_error(synth)
        last_status = synth.status_code
        last_message = message or status
        if synth.status_code == 402 and "library voices" in (message or "").lower():
            library_blocked = True
            continue
        if synth.status_code in (401, 403):
            break
    if library_blocked:
        return (
            False,
            "ElevenLabs free plan cannot use library voices via the API. "
            "Add a cloned or generated voice, or upgrade the plan.",
        )
    if last_status == 0:
        return False, f"Network error: {last_message or 'synthesis failed'}"
    if last_status == 402:
        return (
            False,
            f"HTTP 402: {last_message or 'quota or plan blocked'} (historical until retested)",
        )
    return False, f"HTTP {last_status}: {last_message or 'synthesis failed'}"


class ElevenLabsProvider(BaseVoiceProvider):
    """ElevenLabs neural TTS, Scribe STT, Realtime tokens, and ElevenAgents provider."""

    @staticmethod
    def _normalize_stt_language_code(raw: str | None) -> str | None:
        if not raw or not raw.strip():
            return None
        return raw.strip().split("-")[0].lower()

    def _resolve_voice_id(self, request_voice: str | None) -> str:
        for candidate in (
            request_voice,
            self.config.default_voice_id,
            "21m00Tcm4TlvDq8ikWAM",
        ):
            if is_plausible_elevenlabs_voice_id(candidate):
                return str(candidate).strip()
        return "21m00Tcm4TlvDq8ikWAM"

    @property
    def is_configured(self) -> bool:
        return bool(self.config.enabled and self.config.api_key)

    def _headers(self, traceparent: str | None = None, json_body: bool = True) -> dict[str, str]:
        if not self.config.api_key:
            raise VoiceProviderError(
                "ElevenLabs API key is not configured.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        hdrs = {"xi-api-key": self.config.api_key}
        if json_body:
            hdrs["Content-Type"] = "application/json"
        if traceparent:
            hdrs["traceparent"] = traceparent
        return hdrs

    async def _post_tts(
        self,
        *,
        voice_id: str,
        model: str,
        text: str,
        traceparent: str,
        trace_id: str,
    ) -> httpx.Response:
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        headers = self._headers(traceparent=traceparent)
        headers["Accept"] = "audio/mpeg"
        payload: dict[str, Any] = {
            "text": text,
            "model_id": model,
            "voice_settings": {"stability": 0.5, "similarity_boost": 0.75},
        }
        client = get_http_client()
        return await client.post(
            f"{base_url}/v1/text-to-speech/{voice_id}",
            headers=headers,
            json=payload,
            timeout=self._timeout(),
        )

    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "eleven_turbo_v2_5"
        voice_id = self._resolve_voice_id(request.voice_id)
        clean = clean_speech_text(request.text, max_chars=4000)
        if not clean:
            raise VoiceProviderError(
                "ElevenLabs TTS skipped: empty text after cleanup.",
                provider=self.name,
                status_code=400,
                retryable=False,
            )

        resp = await self._post_tts(
            voice_id=voice_id,
            model=model,
            text=clean,
            traceparent=traceparent,
            trace_id=trace_id,
        )
        if resp.status_code == 400:
            retry_voice = voice_id
            retry_model = "eleven_multilingual_v2"
            resp = await self._post_tts(
                voice_id=retry_voice,
                model=retry_model,
                text=clean,
                traceparent=traceparent,
                trace_id=trace_id,
            )
            if resp.is_success:
                voice_id = retry_voice
                model = retry_model

        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

        return make_tts_response(
            audio=resp.content,
            provider=self.name,
            model=model,
            voice_id=voice_id,
            started_at=t0,
            content_type="audio/mpeg",
            trace_id=trace_id,
        )

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        trace_id, traceparent = make_traceparent()
        model = request.model or self.config.default_model or "eleven_turbo_v2_5"
        voice_id = self._resolve_voice_id(request.voice_id)
        clean = clean_speech_text(request.text, max_chars=4000)
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        headers = self._headers(traceparent=traceparent)
        headers["Accept"] = "audio/mpeg"

        client = get_http_client()
        async with client.stream(
            "POST",
            f"{base_url}/v1/text-to-speech/{voice_id}/stream",
            headers=headers,
            json={"text": clean, "model_id": model},
            timeout=self._timeout(),
        ) as resp:
            if not resp.is_success:
                await resp.aread()
                raise self._classify_response_error(resp, trace_id=trace_id)
            async for chunk in resp.aiter_bytes(chunk_size=8192):
                if chunk:
                    yield chunk

    async def transcribe_audio(
        self,
        request: STTRequest,
        *,
        model: str = "scribe_v2",
    ) -> STTResponse:
        """Transcribe audio bytes via ElevenLabs Scribe (`/v1/speech-to-text`)."""
        t0 = time.monotonic()
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        headers = self._headers(traceparent=traceparent, json_body=False)

        form_data: dict[str, str] = {"model_id": model}
        lang = self._normalize_stt_language_code(request.language)
        if lang:
            form_data["language_code"] = lang
        if request.diarize:
            form_data["diarize"] = "true"

        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/speech-to-text",
            headers=headers,
            data=form_data,
            files={
                "file": (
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
                "ElevenLabs Scribe returned empty transcript.",
                provider=self.name,
                retryable=True,
                trace_id=trace_id,
            )

        words = payload.get("words") if isinstance(payload.get("words"), list) else []
        speakers: list[dict[str, Any]] = []
        if request.diarize and words:
            seen: set[str] = set()
            for w in words:
                if isinstance(w, dict) and w.get("speaker_id"):
                    sid = str(w["speaker_id"])
                    if sid not in seen:
                        seen.add(sid)
                        speakers.append({"speakerId": sid})

        return STTResponse(
            text=text,
            provider=self.name,
            model=model,
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
            language_code=payload.get("language_code"),
            speakers=speakers,
        )

    async def create_stt_realtime_token(self) -> str:
        """Mint a single-use token for browser WSS Scribe Realtime (`/v1/single-use-token/realtime_scribe`)."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/single-use-token/realtime_scribe",
            headers=self._headers(traceparent=traceparent, json_body=False),
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        token = str(resp.json().get("token") or "")
        if not token:
            raise VoiceProviderError(
                "ElevenLabs did not return a realtime_scribe token.",
                provider=self.name,
                retryable=True,
                trace_id=trace_id,
            )
        return token

    async def list_voice_agents(self) -> list[dict[str, Any]]:
        """List non-archived ElevenAgents (`GET /v1/convai/agents`)."""
        if not self.config.api_key:
            return []
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/convai/agents",
            headers=self._headers(traceparent=traceparent, json_body=False),
            params={"page_size": 50},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        agents = resp.json().get("agents", [])
        out: list[dict[str, Any]] = []
        for item in agents:
            if not isinstance(item, dict) or item.get("archived"):
                continue
            aid = str(item.get("agent_id") or "").strip()
            if aid:
                out.append(
                    {
                        "agent_id": aid,
                        "name": str(item.get("name") or aid),
                        "voice_id": str(item.get("voice_id") or ""),
                    }
                )
        return out

    async def create_voice_agent(self, config: VoiceAgentConfig) -> str:
        """Create a hosted ElevenAgents conversational AI agent (`/v1/convai/agents/create`)."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        voice_id = self._resolve_voice_id(
            config.voice_id or self.config.default_voice_id,
        )
        agent_lang = config.metadata.get("language") or elevenlabs_agent_language(
            str(config.metadata.get("speechLocale") or "en-IN")
        )
        prompt_cfg: dict[str, Any] = {"prompt": config.system_prompt}
        if config.tools:
            prompt_cfg["tools"] = config.tools
        payload: dict[str, Any] = {
            "name": config.name,
            "conversation_config": {
                "agent": {
                    "prompt": prompt_cfg,
                    "first_message": config.metadata.get(
                        "firstMessage",
                        "Hello! I am JARVIS. How can I help you today?",
                    ),
                    "language": agent_lang,
                },
                "tts": {
                    "voice_id": voice_id,
                    "model_id": "eleven_flash_v2_5",
                },
            },
        }
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/convai/agents/create",
            headers=self._headers(traceparent=traceparent),
            json=payload,
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        return str(resp.json().get("agent_id") or "")

    async def update_voice_agent(self, agent_id: str, config: VoiceAgentConfig) -> None:
        """Update an existing ElevenAgents configuration."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        voice_id = config.voice_id or self.config.default_voice_id or "21m00Tcm4TlvDq8ikWAM"
        payload: dict[str, Any] = {
            "name": config.name,
            "conversation_config": {
                "agent": {
                    "prompt": {"prompt": config.system_prompt},
                },
                "tts": {"voice_id": voice_id},
            },
        }
        client = get_http_client()
        resp = await client.patch(
            f"{base_url}/v1/convai/agents/{agent_id}",
            headers=self._headers(traceparent=traceparent),
            json=payload,
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)

    async def create_agent_session(self, agent_id: str) -> VoiceAgentSession:
        """Issue a short-lived signed WebSocket URL for an ElevenAgents browser call."""
        trace_id, traceparent = make_traceparent()
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/convai/conversation/get-signed-url",
            headers=self._headers(traceparent=traceparent, json_body=False),
            params={"agent_id": agent_id, "include_conversation_id": "true"},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp, trace_id=trace_id)
        data = resp.json()
        signed_url = str(data.get("signed_url") or "")
        expires_at = (datetime.now(UTC) + timedelta(minutes=10)).isoformat()
        return VoiceAgentSession(
            session_id=str(data.get("conversation_id") or f"el-{agent_id}"),
            agent_id=agent_id,
            provider=self.name,
            token=signed_url,
            expires_at=expires_at,
            websocket_url=signed_url,
        )

    async def mint_realtime_token(
        self,
        *,
        agent_id: str | None = None,
    ) -> RealtimeTokenResponse:
        """Mint browser-safe ephemeral WebSocket credentials for ElevenLabs Realtime & Scribe."""
        configured_agent = agent_id or str(self.config.extra.get("agent_id") or "").strip()
        stt_token = await self.create_stt_realtime_token()
        stt_ws = (
            "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
            f"?model_id=scribe_v2_realtime&token={stt_token}"
        )
        expires_at = (datetime.now(UTC) + timedelta(minutes=10)).isoformat()

        if configured_agent:
            sess = await self.create_agent_session(configured_agent)
            return RealtimeTokenResponse(
                provider=self.name,
                mode="eleven-convai",
                websocket_url=sess.websocket_url or "",
                token=sess.token,
                agent_id=configured_agent,
                expires_at=sess.expires_at,
                stt_token=stt_token,
                stt_websocket_url=stt_ws,
            )

        return RealtimeTokenResponse(
            provider=self.name,
            mode="eleven-scribe-hybrid",
            websocket_url="/api/voice/realtime/ws",
            token=stt_token,
            expires_at=expires_at,
            stt_token=stt_token,
            stt_websocket_url=stt_ws,
        )

    async def list_voices(self) -> list[VoiceInfo]:
        if not self.config.api_key:
            return []
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.get(
            f"{base_url}/v1/voices",
            headers={"xi-api-key": self.config.api_key},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        items = resp.json().get("voices", [])
        return [
            VoiceInfo(
                id=str(v["voice_id"]),
                name=str(v.get("name") or v["voice_id"]),
                provider=self.name,
                language=str((v.get("labels") or {}).get("accent") or "en-US"),
                gender=(v.get("labels") or {}).get("gender"),
                preview_url=v.get("preview_url"),
                cloned=v.get("category") == "cloned",
            )
            for v in items
            if isinstance(v, dict) and v.get("voice_id")
        ]

    async def create_voice_clone(
        self,
        name: str,
        reference_audio: bytes,
        *,
        description: str | None = None,
    ) -> str:
        if not self.config.api_key:
            raise VoiceProviderError(
                "ElevenLabs key required for voice cloning.",
                provider=self.name,
                authentication_error=True,
                retryable=False,
            )
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.post(
            f"{base_url}/v1/voices/add",
            headers={"xi-api-key": self.config.api_key},
            data={"name": name, "description": description or f"JARVIS voice clone: {name}"},
            files={"files": ("reference.mp3", reference_audio, "audio/mpeg")},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)
        return str(resp.json().get("voice_id") or "")

    async def delete_voice(self, voice_id: str) -> None:
        if not self.config.api_key:
            return
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        client = get_http_client()
        resp = await client.delete(
            f"{base_url}/v1/voices/{voice_id}",
            headers={"xi-api-key": self.config.api_key},
            timeout=self._timeout(),
        )
        if not resp.is_success:
            raise self._classify_response_error(resp)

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
                detail="ElevenLabs key not saved in Admin Vault or .env",
            )
        base_url = self.config.base_url or "https://api.elevenlabs.io"
        try:
            client = get_http_client()
            ok, probe_detail = await probe_elevenlabs_synthesis(
                client,
                self.config.api_key or "",
                base_url=base_url,
            )
            return VoiceProviderHealth(
                provider=self.name,
                healthy=ok,
                configured=True,
                latency_ms=int((time.monotonic() - t0) * 1000),
                supports_streaming=True,
                supports_realtime=True,
                supports_voice_cloning=True,
                supports_voice_agents=True,
                detail=probe_detail,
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
