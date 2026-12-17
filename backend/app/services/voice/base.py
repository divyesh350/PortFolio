"""
File: base.py
Description: Abstract base class and HTTP/tracing helpers for unified VoiceProvider
             implementations.

Responsibilities:
    - Define BaseVoiceProvider interface for TTS, streaming, cloning, voice agents,
      and health checks.
    - Classify httpx responses and exceptions into structured VoiceProviderError.
    - Generate W3C traceparent headers for distributed tracing across providers.
    - Sanitize markdown text cleanly for speech synthesis.

Dependencies:
    - httpx
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import re
import secrets
import time
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.services.voice.types import (
    TTSRequest,
    TTSResponse,
    VoiceAgentConfig,
    VoiceAgentSession,
    VoiceInfo,
    VoiceProviderConfig,
    VoiceProviderError,
    VoiceProviderHealth,
)

_MD_CODEBLOCK_RE = re.compile(r"```[\s\S]*?```")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:https?://|/)[^)]+\)")
_RAW_URL_RE = re.compile(r"https?://\S+")
_TABLE_DIV_RE = re.compile(r"^\s*\|[-:\s|]+\|\s*$", re.MULTILINE)


def make_traceparent() -> tuple[str, str]:
    """Return a W3C (trace_id, traceparent) pair for outbound provider requests."""
    trace_id = secrets.token_hex(16)
    span_id = secrets.token_hex(8)
    return trace_id, f"00-{trace_id}-{span_id}-01"


def clean_speech_text(text: str, *, max_chars: int = 2400) -> str:
    """Strip markdown syntax and raw URLs so TTS providers speak naturally."""
    cleaned = _MD_CODEBLOCK_RE.sub(" code block ", text or "")
    cleaned = _MD_LINK_RE.sub(r"\1", cleaned)
    cleaned = _RAW_URL_RE.sub("", cleaned)
    cleaned = _TABLE_DIV_RE.sub("", cleaned)
    cleaned = (
        cleaned.replace("|", ", ")
        .replace("**", "")
        .replace("__", "")
        .replace("`", "")
        .replace("#", " ")
        .replace("—", ", ")
        .strip()
    )
    cleaned = re.sub(r"(?m)^\s*[-*•]\s+", "", cleaned)
    cleaned = re.sub(r"\s+([,.!?;:])", r"\1", cleaned)
    return " ".join(cleaned.split())[:max_chars]


class BaseVoiceProvider(ABC):
    """Unified base class implemented by all server-side voice providers."""

    name: str
    config: VoiceProviderConfig

    def __init__(self, config: VoiceProviderConfig) -> None:
        self.config = config
        self.name = config.name

    @property
    def is_configured(self) -> bool:
        """Return True when the provider is enabled and has credentials (if required)."""
        return self.config.enabled

    def _timeout(self) -> float:
        return max(1.0, self.config.timeout_ms / 1000.0)

    def _classify_response_error(
        self,
        response: httpx.Response,
        *,
        trace_id: str | None = None,
    ) -> VoiceProviderError:
        """Convert a non-2xx HTTP response into a classified VoiceProviderError."""
        status = response.status_code
        provider_trace = (
            response.headers.get("x-fish-trace-id")
            or response.headers.get("x-request-id")
            or trace_id
        )
        snippet = response.text[:240].strip()
        if status in (401, 403):
            return VoiceProviderError(
                f"{self.name} authentication failed (HTTP {status}): {snippet}",
                provider=self.name,
                status_code=status,
                retryable=False,
                authentication_error=True,
                trace_id=provider_trace,
            )
        if status == 402:
            return VoiceProviderError(
                f"{self.name} quota exceeded (HTTP 402): {snippet}",
                provider=self.name,
                status_code=status,
                retryable=True,
                quota_exceeded=True,
                trace_id=provider_trace,
            )
        if status == 429:
            return VoiceProviderError(
                f"{self.name} rate limited (HTTP 429): {snippet}",
                provider=self.name,
                status_code=status,
                retryable=True,
                rate_limited=True,
                trace_id=provider_trace,
            )
        if status >= 500:
            return VoiceProviderError(
                f"{self.name} server error (HTTP {status}): {snippet}",
                provider=self.name,
                status_code=status,
                retryable=True,
                trace_id=provider_trace,
            )
        return VoiceProviderError(
            f"{self.name} request failed (HTTP {status}): {snippet}",
            provider=self.name,
            status_code=status,
            retryable=False,
            trace_id=provider_trace,
        )

    def _classify_exception(
        self,
        exc: Exception,
        *,
        trace_id: str | None = None,
    ) -> VoiceProviderError:
        """Convert transport exceptions into classified VoiceProviderError."""
        if isinstance(exc, VoiceProviderError):
            return exc
        if isinstance(exc, httpx.TimeoutException):
            return VoiceProviderError(
                f"{self.name} request timed out: {exc}",
                provider=self.name,
                retryable=True,
                timeout=True,
                trace_id=trace_id,
            )
        if isinstance(exc, httpx.HTTPError | OSError):
            return VoiceProviderError(
                f"{self.name} network error: {exc}",
                provider=self.name,
                retryable=True,
                network_error=True,
                trace_id=trace_id,
            )
        return VoiceProviderError(
            f"{self.name} unexpected failure: {exc}",
            provider=self.name,
            retryable=True,
            trace_id=trace_id,
        )

    @abstractmethod
    async def synthesize(self, request: TTSRequest) -> TTSResponse:
        """Synthesize complete audio bytes for the given request."""

    async def stream_synthesize(self, request: TTSRequest) -> AsyncIterator[bytes]:
        """Yield audio chunks; defaults to wrapping full synthesis when streaming isn't native."""
        resp = await self.synthesize(request)
        if resp.audio:
            chunk_size = 16384
            for idx in range(0, len(resp.audio), chunk_size):
                yield resp.audio[idx : idx + chunk_size]

    async def list_voices(self) -> list[VoiceInfo]:
        """List available voices on this provider."""
        return []

    async def get_voice(self, voice_id: str) -> VoiceInfo | None:
        """Fetch metadata for a specific voice ID."""
        for voice in await self.list_voices():
            if voice.id == voice_id:
                return voice
        return None

    async def create_voice_clone(
        self,
        name: str,
        reference_audio: bytes,
        *,
        description: str | None = None,
    ) -> str:
        """Create a cloned voice and return its provider voice ID."""
        del name, reference_audio, description
        raise VoiceProviderError(
            f"{self.name} does not support voice cloning.",
            provider=self.name,
            retryable=False,
        )

    async def delete_voice(self, voice_id: str) -> None:
        """Delete a custom/cloned voice."""
        del voice_id
        raise VoiceProviderError(
            f"{self.name} does not support deleting voices.",
            provider=self.name,
            retryable=False,
        )

    async def create_voice_agent(self, config: VoiceAgentConfig) -> str:
        """Create a hosted voice agent and return its agent ID."""
        del config
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agents.",
            provider=self.name,
            retryable=False,
        )

    async def list_voice_agents(self) -> list[dict[str, Any]]:
        """List existing hosted voice agents on this provider."""
        return []

    async def update_voice_agent(self, agent_id: str, config: VoiceAgentConfig) -> None:
        """Update an existing hosted voice agent."""
        del agent_id, config
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agents.",
            provider=self.name,
            retryable=False,
        )

    async def publish_voice_agent(self, agent_id: str) -> None:
        """Publish a hosted voice agent."""
        del agent_id
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agents.",
            provider=self.name,
            retryable=False,
        )

    async def create_agent_session(self, agent_id: str) -> VoiceAgentSession:
        """Create a short-lived session token for a voice agent."""
        del agent_id
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agent sessions.",
            provider=self.name,
            retryable=False,
        )

    async def get_agent_session(self, session_id: str) -> VoiceAgentSession:
        """Fetch an active voice agent session."""
        del session_id
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agent sessions.",
            provider=self.name,
            retryable=False,
        )

    async def end_agent_session(self, session_id: str) -> None:
        """Terminate an active voice agent session."""
        del session_id
        raise VoiceProviderError(
            f"{self.name} does not support hosted voice agent sessions.",
            provider=self.name,
            retryable=False,
        )

    async def health_check(self) -> VoiceProviderHealth:
        """Perform a lightweight provider readiness check."""
        t0 = time.monotonic()
        configured = self.is_configured
        return VoiceProviderHealth(
            provider=self.name,
            healthy=configured,
            configured=configured,
            latency_ms=int((time.monotonic() - t0) * 1000),
            supports_streaming=self.config.supports_streaming,
            supports_realtime=self.config.supports_realtime,
            supports_voice_cloning=self.config.supports_voice_cloning,
            supports_voice_agents=self.config.supports_voice_agents,
            detail="Configured" if configured else "API key not configured",
        )


def make_tts_response(
    *,
    audio: bytes,
    provider: str,
    model: str,
    voice_id: str,
    started_at: float,
    content_type: str = "audio/mpeg",
    trace_id: str | None = None,
    extra_meta: dict[str, Any] | None = None,
) -> TTSResponse:
    """Construct a TTSResponse with computed elapsed latency."""
    del extra_meta
    return TTSResponse(
        audio=audio,
        provider=provider,
        model=model,
        voice_id=voice_id,
        latency_ms=max(1, int((time.monotonic() - started_at) * 1000)),
        content_type=content_type,
        trace_id=trace_id,
    )
