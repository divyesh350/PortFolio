"""
File: types.py
Description: Shared dataclasses, enums, errors, and fallback configuration types
             for the unified VoiceProvider abstraction layer.

Responsibilities:
    - Define canonical VoiceProviderName literals (Fish Audio, Murf, ElevenLabs,
      OpenAI, Azure, Google, Edge TTS, Kokoro, Browser Speech Synthesis).
    - Define TTSRequest, TTSResponse, StreamingTTSChunk, VoiceInfo,
      VoiceAgentConfig, VoiceAgentSession, VoiceProviderHealth, VoiceProviderUsage.
    - Define VoiceProviderError with HTTP/retry/quota/rate-limit classification.
    - Provide shared FallbackConfig defaults and normalization helpers.

Dependencies:
    - pydantic

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

VoiceProviderName = Literal[
    "cartesia",
    "fish-audio",
    "murf",
    "elevenlabs",
    "openai",
    "azure",
    "google",
    "edge-tts",
    "kokoro",
    "browser-speech-synthesis",
]

ServerVoiceProviderName = Literal[
    "cartesia",
    "fish-audio",
    "murf",
    "elevenlabs",
    "openai",
    "azure",
    "google",
    "edge-tts",
]

VoiceUseCase = Literal["tts", "streaming", "realtime", "voice-agent"]

DEFAULT_FALLBACK_ORDER: list[str] = [
    "cartesia",
    "fish-audio",
    "murf",
    "elevenlabs",
    "openai",
    "azure",
    "google",
    "edge-tts",
]

USE_CASE_PREFERRED_ORDER: dict[str, list[str]] = {
    "tts": ["fish-audio", "murf", "elevenlabs", "openai", "azure", "google", "edge-tts"],
    "streaming": ["fish-audio", "murf", "elevenlabs", "openai", "edge-tts"],
    "realtime": ["fish-audio", "murf", "elevenlabs", "edge-tts"],
    "voice-agent": ["fish-audio", "elevenlabs"],
}

PROVIDER_ALIASES: dict[str, str] = {
    "edge": "edge-tts",
    "edge_tts": "edge-tts",
    "edge-tts": "edge-tts",
    "cartesia": "cartesia",
    "fish": "fish-audio",
    "fish_audio": "fish-audio",
    "fish-audio": "fish-audio",
    "murf": "murf",
    "murf-ai": "murf",
    "elevenlabs": "elevenlabs",
    "eleven": "elevenlabs",
    "openai": "openai",
    "openai-tts": "openai",
    "azure": "azure",
    "azure-speech": "azure",
    "google": "google",
    "google-tts": "google",
    "kokoro": "kokoro",
    "local_kokoro": "kokoro",
    "browser": "browser-speech-synthesis",
    "browser-speech-synthesis": "browser-speech-synthesis",
}

DEFAULT_PROVIDER_VOICES: dict[str, str] = {
    "cartesia": "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
    "fish-audio": "",
    "murf": "",
    "elevenlabs": "21m00Tcm4TlvDq8ikWAM",
    "openai": "nova",
    "azure": "en-US-JennyNeural",
    "google": "en-US-Standard-C",
    "edge-tts": "en-IN-NeerjaNeural",
}

DEFAULT_PROVIDER_MODELS: dict[str, str] = {
    "cartesia": "sonic-3.6",
    "fish-audio": "s2.1-pro-free",
    "murf": "falcon-2.1",
    "elevenlabs": "eleven_flash_v2_5",
    "openai": "tts-1",
    "azure": "neural",
    "google": "standard",
    "edge-tts": "edge",
}

DEFAULT_STT_ORDER: list[str] = [
    "elevenlabs",
    "fish-audio",
    "groq",
    "gemini",
]

DEFAULT_PROVIDER_OVERRIDES: dict[str, str] = {
    "tts": "auto",
    "streaming": "auto",
    "realtime": "auto",
    "voice-agent": "auto",
    "stt": "auto",
}

DEFAULT_TURN_DETECTION: dict[str, Any] = {
    "type": "server_vad",
    "threshold": 0.5,
    "prefixPaddingMs": 300,
    "silenceDurationMs": 700,
}

DEFAULT_LIVE_CALL: dict[str, Any] = {
    "autoSendCapMs": 1600,
    "autoSendExtendedMs": 2400,
    "autoSendAbsoluteMs": 3000,
    "maxUtteranceMs": 20000,
    "utteranceCeilingMs": 12000,
    "noCaptionCapMs": 6000,
    "micAutoGainControl": False,
    "bargeInMinEnergy": 0.32,
    "bargeInSustainMs": 450,
}


def merge_live_call_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Merge persisted live-call endpointing settings with safe defaults."""
    base = dict(DEFAULT_LIVE_CALL)
    if not isinstance(raw, dict):
        return base
    cap = raw.get("autoSendCapMs")
    if isinstance(cap, int) and 400 <= cap <= 3000:
        base["autoSendCapMs"] = cap
    ext = raw.get("autoSendExtendedMs")
    if isinstance(ext, int) and 400 <= ext <= 3000:
        base["autoSendExtendedMs"] = ext
    absolute = raw.get("autoSendAbsoluteMs")
    if isinstance(absolute, int) and 1000 <= absolute <= 5000:
        base["autoSendAbsoluteMs"] = absolute
    max_u = raw.get("maxUtteranceMs")
    if isinstance(max_u, int) and 3000 <= max_u <= 60000:
        base["maxUtteranceMs"] = max_u
    ceil = raw.get("utteranceCeilingMs")
    if isinstance(ceil, int) and 5000 <= ceil <= 60000:
        base["utteranceCeilingMs"] = ceil
    no_cap = raw.get("noCaptionCapMs")
    if isinstance(no_cap, int) and 2000 <= no_cap <= 20000:
        base["noCaptionCapMs"] = no_cap
    if isinstance(raw.get("micAutoGainControl"), bool):
        base["micAutoGainControl"] = raw["micAutoGainControl"]
    barge_e = raw.get("bargeInMinEnergy")
    if isinstance(barge_e, int | float) and 0.15 <= float(barge_e) <= 0.8:
        base["bargeInMinEnergy"] = float(barge_e)
    barge_ms = raw.get("bargeInSustainMs")
    if isinstance(barge_ms, int) and 120 <= barge_ms <= 1500:
        base["bargeInSustainMs"] = barge_ms
    return base


DEFAULT_VOICE_FALLBACK_CONFIG: dict[str, Any] = {
    "enabled": True,
    "maxFallbacks": 4,
    "timeoutMs": 10000,
    "fallbackOn": {
        "rateLimit": True,
        "serverError": True,
        "timeout": True,
        "quotaExceeded": True,
        "networkError": True,
        "authenticationError": False,
    },
    "preferredOrder": list(DEFAULT_FALLBACK_ORDER),
    "sttOrder": list(DEFAULT_STT_ORDER),
    "providerOverrides": dict(DEFAULT_PROVIDER_OVERRIDES),
    "turnDetection": dict(DEFAULT_TURN_DETECTION),
    "excludedProviders": ["browser-speech-synthesis", "kokoro"],
    "providerVoices": dict(DEFAULT_PROVIDER_VOICES),
    "providerModels": dict(DEFAULT_PROVIDER_MODELS),
    "speechLocale": "en-IN",
}


def normalize_provider_name(raw: str | None) -> str | None:
    """Normalize shorthand provider names (e.g. 'edge' -> 'edge-tts')."""
    if not raw:
        return None
    cleaned = raw.strip().lower()
    return PROVIDER_ALIASES.get(cleaned, cleaned)


def merge_voice_fallback_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Merge persisted user voice fallback settings with safe defaults."""
    base = {
        "gender": "female",
        "presence": "silent",
        "quietStart": 22,
        "quietEnd": 7,
        "enabled": DEFAULT_VOICE_FALLBACK_CONFIG["enabled"],
        "maxFallbacks": DEFAULT_VOICE_FALLBACK_CONFIG["maxFallbacks"],
        "timeoutMs": DEFAULT_VOICE_FALLBACK_CONFIG["timeoutMs"],
        "fallbackOn": dict(DEFAULT_VOICE_FALLBACK_CONFIG["fallbackOn"]),
        "preferredOrder": list(DEFAULT_FALLBACK_ORDER),
        "sttOrder": list(DEFAULT_STT_ORDER),
        "providerOverrides": dict(DEFAULT_PROVIDER_OVERRIDES),
        "turnDetection": dict(DEFAULT_TURN_DETECTION),
        "excludedProviders": list(DEFAULT_VOICE_FALLBACK_CONFIG["excludedProviders"]),
        "providerVoices": dict(DEFAULT_PROVIDER_VOICES),
        "providerModels": dict(DEFAULT_PROVIDER_MODELS),
        "speechLocale": DEFAULT_VOICE_FALLBACK_CONFIG["speechLocale"],
        "liveCall": dict(DEFAULT_LIVE_CALL),
    }
    if not isinstance(raw, dict):
        return base

    if raw.get("presence") in ("silent", "essential", "companion"):
        base["presence"] = raw["presence"]
    for key in ("quietStart", "quietEnd"):
        if type(raw.get(key)) is int and 0 <= raw[key] < 24:
            base[key] = raw[key]
    if raw.get("gender") in ("female", "male"):
        base["gender"] = raw["gender"]
    if isinstance(raw.get("enabled"), bool):
        base["enabled"] = raw["enabled"]
    if isinstance(raw.get("maxFallbacks"), int) and 0 <= raw["maxFallbacks"] <= 10:
        base["maxFallbacks"] = raw["maxFallbacks"]
    if isinstance(raw.get("timeoutMs"), int) and 1000 <= raw["timeoutMs"] <= 120000:
        base["timeoutMs"] = raw["timeoutMs"]
    if isinstance(raw.get("fallbackOn"), dict):
        for key in base["fallbackOn"]:
            if isinstance(raw["fallbackOn"].get(key), bool):
                base["fallbackOn"][key] = raw["fallbackOn"][key]
    if isinstance(raw.get("preferredOrder"), list):
        normalized = [
            n
            for item in raw["preferredOrder"]
            if isinstance(item, str)
            for n in [normalize_provider_name(item)]
            if n
        ]
        if normalized:
            base["preferredOrder"] = normalized
    if isinstance(raw.get("sttOrder"), list):
        stt_list = [
            item.strip().lower()
            for item in raw["sttOrder"]
            if isinstance(item, str) and item.strip()
        ]
        if stt_list:
            base["sttOrder"] = stt_list
    if isinstance(raw.get("providerOverrides"), dict):
        for uc in base["providerOverrides"]:
            val = raw["providerOverrides"].get(uc)
            if isinstance(val, str) and val.strip():
                norm = normalize_provider_name(val) if uc != "stt" else val.strip().lower()
                if norm:
                    base["providerOverrides"][uc] = norm
    if isinstance(raw.get("turnDetection"), dict):
        td = raw["turnDetection"]
        if td.get("type") in ("server_vad", "semantic_vad"):
            base["turnDetection"]["type"] = td["type"]
        if isinstance(td.get("threshold"), int | float) and 0.0 <= float(td["threshold"]) <= 1.0:
            base["turnDetection"]["threshold"] = float(td["threshold"])
        if isinstance(td.get("prefixPaddingMs"), int) and 0 <= td["prefixPaddingMs"] <= 2000:
            base["turnDetection"]["prefixPaddingMs"] = td["prefixPaddingMs"]
        if isinstance(td.get("silenceDurationMs"), int) and 300 <= td["silenceDurationMs"] <= 5000:
            base["turnDetection"]["silenceDurationMs"] = td["silenceDurationMs"]
    if isinstance(raw.get("excludedProviders"), list):
        base["excludedProviders"] = [
            n
            for item in raw["excludedProviders"]
            if isinstance(item, str)
            for n in [normalize_provider_name(item)]
            if n
        ]
    if isinstance(raw.get("providerVoices"), dict):
        for k, v in raw["providerVoices"].items():
            norm = normalize_provider_name(str(k))
            if norm and isinstance(v, str):
                base["providerVoices"][norm] = v.strip()
    if isinstance(raw.get("speechLocale"), str) and raw["speechLocale"].strip():
        base["speechLocale"] = raw["speechLocale"].strip().lower()
    if isinstance(raw.get("providerModels"), dict):
        for k, v in raw["providerModels"].items():
            norm = normalize_provider_name(str(k))
            if norm and isinstance(v, str) and v.strip():
                model = v.strip()
                if norm == "fish-audio" and model == "s3-pro-free":
                    model = "s2.1-pro-free"
                base["providerModels"][norm] = model
    base["liveCall"] = merge_live_call_config(
        raw.get("liveCall") if isinstance(raw.get("liveCall"), dict) else None
    )
    return base


class VoiceProviderError(Exception):
    """Structured error raised by voice providers for fallback classification."""

    def __init__(
        self,
        message: str,
        *,
        provider: str,
        status_code: int | None = None,
        retryable: bool = True,
        rate_limited: bool = False,
        quota_exceeded: bool = False,
        authentication_error: bool = False,
        timeout: bool = False,
        network_error: bool = False,
        trace_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.provider = provider
        self.status_code = status_code
        self.retryable = retryable
        self.rate_limited = rate_limited
        self.quota_exceeded = quota_exceeded
        self.authentication_error = authentication_error
        self.timeout = timeout
        self.network_error = network_error
        self.trace_id = trace_id


@dataclass(slots=True)
class FallbackConfig:
    """Configuration controlling automatic provider fallback."""

    enabled: bool = True
    max_fallbacks: int = 4
    timeout_ms: int = 30000
    rate_limit: bool = True
    server_error: bool = True
    timeout: bool = True
    quota_exceeded: bool = True
    network_error: bool = True
    authentication_error: bool = False
    excluded_providers: list[str] = field(
        default_factory=lambda: ["browser-speech-synthesis", "kokoro"]
    )
    preferred_order: list[str] | None = None

    @classmethod
    def from_dict(cls, raw: dict[str, Any] | None) -> FallbackConfig:
        merged = merge_voice_fallback_config(raw)
        fo = merged["fallbackOn"]
        return cls(
            enabled=bool(merged["enabled"]),
            max_fallbacks=int(merged["maxFallbacks"]),
            timeout_ms=int(merged["timeoutMs"]),
            rate_limit=bool(fo.get("rateLimit", True)),
            server_error=bool(fo.get("serverError", True)),
            timeout=bool(fo.get("timeout", True)),
            quota_exceeded=bool(fo.get("quotaExceeded", True)),
            network_error=bool(fo.get("networkError", True)),
            authentication_error=bool(fo.get("authenticationError", False)),
            excluded_providers=list(merged["excludedProviders"]),
            preferred_order=list(merged["preferredOrder"]),
        )


@dataclass(slots=True)
class VoiceProviderConfig:
    """Runtime configuration for a single voice provider instance."""

    name: str
    priority: int
    enabled: bool
    api_key: str | None = None
    agents_api_key: str | None = None
    region: str | None = None
    base_url: str = ""
    models: list[str] = field(default_factory=list)
    default_model: str = ""
    default_voice_id: str = ""
    supports_streaming: bool = False
    supports_realtime: bool = False
    supports_voice_cloning: bool = False
    supports_voice_agents: bool = False
    timeout_ms: int = 30000
    retry_attempts: int = 2
    retry_backoff_ms: int = 400
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class TTSRequest:
    """Unified TTS synthesis request."""

    text: str
    voice_id: str | None = None
    model: str | None = None
    format: str = "mp3"
    speed: float = 1.0
    latency: str = "normal"
    provider: str | None = None
    use_case: VoiceUseCase = "tts"
    is_live_call: bool = False
    cache_ttl_sec: int | None = None


@dataclass(slots=True)
class TTSResponse:
    """Unified TTS synthesis result with provider & trace metadata."""

    audio: bytes
    provider: str
    model: str
    voice_id: str
    latency_ms: int
    content_type: str = "audio/mpeg"
    fallback_count: int = 0
    cached: bool = False
    trace_id: str | None = None


@dataclass(slots=True)
class VoiceInfo:
    """Metadata describing an available voice on a provider."""

    id: str
    name: str
    provider: str
    language: str = "en-US"
    gender: str | None = None
    preview_url: str | None = None
    cloned: bool = False


@dataclass(slots=True)
class VoiceAgentConfig:
    """Configuration for creating or updating a hosted Voice Agent."""

    name: str
    system_prompt: str
    voice_id: str = ""
    model: str = "s3-pro"
    tools: list[dict[str, Any]] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class VoiceAgentSession:
    """Short-lived session token / WebSocket descriptor for a Voice Agent."""

    session_id: str
    agent_id: str
    provider: str
    token: str
    expires_at: str
    websocket_url: str | None = None


@dataclass(slots=True)
class VoiceProviderHealth:
    """Health & readiness status for one voice provider."""

    provider: str
    healthy: bool
    configured: bool
    secret_source: str = "none"
    latency_ms: int | None = None
    circuit_open: bool = False
    supports_streaming: bool = False
    supports_realtime: bool = False
    supports_voice_cloning: bool = False
    supports_voice_agents: bool = False
    detail: str = ""


@dataclass(slots=True)
class VoiceProviderUsage:
    """Monthly usage & limit telemetry for one voice provider."""

    provider: str
    requests_month: int = 0
    characters_month: int = 0
    errors_month: int = 0
    monthly_char_cap: int | None = None
    cap_reached: bool = False
    reserved_for_live_call: bool = False


@dataclass(slots=True)
class STTRequest:
    """Unified batch speech-to-text request."""

    audio_bytes: bytes
    filename: str = "voice.webm"
    content_type: str = "audio/webm"
    language: str | None = None
    diarize: bool = False
    provider: str | None = None
    context_hint: str | None = None


@dataclass(slots=True)
class STTResponse:
    """Unified speech-to-text transcript response."""

    text: str
    provider: str
    model: str
    latency_ms: int
    language_code: str | None = None
    fallback_count: int = 0
    speakers: list[dict[str, Any]] = field(default_factory=list)


@dataclass(slots=True)
class RealtimeTokenResponse:
    """Ephemeral browser WebSocket token / signed URL for live voice calls."""

    provider: str
    mode: str
    websocket_url: str
    token: str = ""
    agent_id: str | None = None
    expires_at: str = ""
    stt_token: str | None = None
    stt_websocket_url: str | None = None
    fallback_count: int = 0
