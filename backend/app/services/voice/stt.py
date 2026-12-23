"""
File: stt.py
Description: Unified Speech-to-Text (STT) service with multi-provider automatic fallback
             across ElevenLabs Scribe, Fish Audio ASR, Groq Whisper, and Google Gemini.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import base64
import logging
import time
from datetime import UTC, datetime
from typing import Any

import httpx
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_http_client, get_jarvis_settings, redis_incr, tenant_redis_key
from app.services.secrets import resolve_many_secrets
from app.services.voice.base import make_traceparent
from app.services.voice.providers.elevenlabs import ElevenLabsProvider
from app.services.voice.providers.fish_audio import FishAudioProvider
from app.services.voice.speech_locale import (
    DEFAULT_SPEECH_LOCALE,
    GEMINI_ENGLISH_PROMPT,
    GEMINI_HINGLISH_PROMPT,
    WHISPER_HINGLISH_PROMPT,
    has_arabic_script,
    has_indic_or_arabic_script,
    is_misdetected_for_locale,
    normalize_speech_locale,
    stt_iso6391,
    stt_order_for_locale,
)
from app.services.voice.types import (
    DEFAULT_STT_ORDER,
    STTRequest,
    STTResponse,
    VoiceProviderConfig,
    VoiceProviderError,
    merge_voice_fallback_config,
    normalize_provider_name,
)

logger = logging.getLogger(__name__)

STT_SECRET_KEYS = ["elevenlabs", "fish_audio_tts", "groq", "gemini"]

# Known Whisper hallucination phrases produced when decoding silence or white noise.
_WHISPER_SILENCE_PHRASES = frozenset(
    {
        "thank you",
        "thank you.",
        "thanks for watching",
        "thanks for watching.",
        "you",
        "bye",
        "bye.",
        "mbc news",
        "subscribe",
    }
)


class STTService:
    """Multi-provider speech-to-text orchestrator using DB-vaulted API keys."""

    def __init__(self, db: AsyncSession, redis_client: Redis | None = None) -> None:
        self.db = db
        self.redis = redis_client

    async def _record_usage(self, provider_name: str, ok: bool) -> None:
        if self.redis is None:
            return
        mk = datetime.now(UTC).strftime("%Y%m")
        suffix = "req" if ok else "err"
        await redis_incr(
            self.redis,
            tenant_redis_key(None, f"jarvis:voice:stt:{provider_name}:{mk}:{suffix}"),
            ex=60 * 60 * 24 * 45,
        )

    def _resolve_language(self, request: STTRequest, speech_locale: str) -> tuple[str | None, str]:
        """Return (iso6391 language hint, normalized speech locale)."""
        locale = normalize_speech_locale(speech_locale)
        if request.language:
            lang = request.language.strip()
            if "-" in lang:
                lang = lang.split("-")[0]
            return lang, locale
        iso = stt_iso6391(locale)
        return iso, locale

    async def _transcribe_groq(
        self,
        api_key: str,
        request: STTRequest,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> STTResponse:
        t0 = time.monotonic()
        trace_id, _ = make_traceparent()
        data: dict[str, str] = {
            "model": "whisper-large-v3-turbo",
            "response_format": "verbose_json",
        }
        if language:
            data["language"] = language
        if prompt:
            data["prompt"] = prompt
        client = get_http_client()
        resp = await client.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {api_key}"},
            files={
                "file": (
                    request.filename or "voice.webm",
                    request.audio_bytes,
                    request.content_type or "audio/webm",
                )
            },
            data=data,
            timeout=25.0,
        )
        if not resp.is_success:
            raise VoiceProviderError(
                f"Groq Whisper failed (HTTP {resp.status_code})",
                provider="groq",
                status_code=resp.status_code,
                rate_limited=resp.status_code == 429,
                quota_exceeded=resp.status_code == 402,
                authentication_error=resp.status_code in (401, 403),
                retryable=resp.status_code >= 500 or resp.status_code in (402, 429),
                trace_id=trace_id,
            )
        payload = resp.json()
        text = str(payload.get("text") or "").strip()
        if not text or not any(ch.isalnum() for ch in text):
            raise VoiceProviderError(
                "Groq Whisper detected silence/empty speech.",
                provider="groq",
                retryable=True,
                trace_id=trace_id,
            )
        segments = payload.get("segments")
        avg_no_speech = 0.0
        if isinstance(segments, list) and segments:
            probs = [
                float(seg.get("no_speech_prob") or 0.0) for seg in segments if isinstance(seg, dict)
            ]
            if probs:
                avg_no_speech = sum(probs) / len(probs)
        if text.lower().strip() in _WHISPER_SILENCE_PHRASES and avg_no_speech >= 0.45:
            raise VoiceProviderError(
                "Groq Whisper detected silence/ambient noise artifact.",
                provider="groq",
                retryable=True,
                trace_id=trace_id,
            )
        if (
            isinstance(segments, list)
            and segments
            and all(
                isinstance(seg, dict) and float(seg.get("no_speech_prob") or 0.0) >= 0.85
                for seg in segments
            )
        ):
            raise VoiceProviderError(
                "Groq Whisper detected silence/background noise.",
                provider="groq",
                retryable=True,
                trace_id=trace_id,
            )
        if segments and all(
            isinstance(seg, dict) and (seg.get("avg_logprob") or 0) < -1.0 for seg in segments
        ):
            raise VoiceProviderError(
                "Unclear speech. Please repeat that.",
                provider="groq",
                retryable=True,
                trace_id=trace_id,
            )
        detected_lang = str(payload.get("language") or "").strip() or language
        return STTResponse(
            text=text,
            provider="groq",
            model="whisper-large-v3-turbo",
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
            language_code=detected_lang,
        )

    async def _transcribe_gemini(
        self,
        api_key: str,
        request: STTRequest,
        *,
        prompt_text: str | None = None,
    ) -> STTResponse:
        t0 = time.monotonic()
        b64 = base64.b64encode(request.audio_bytes).decode("ascii")
        mime = request.content_type if request.content_type.startswith("audio/") else "audio/webm"
        instruction = prompt_text or (
            "Transcribe the user's speech accurately. Return ONLY the transcript text."
        )
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            "gemini-2.5-flash:generateContent"
        )
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": instruction},
                        {"inlineData": {"mimeType": mime, "data": b64}},
                    ],
                }
            ]
        }
        client = get_http_client()
        resp = await client.post(url, headers={"x-goog-api-key": api_key}, json=body, timeout=25.0)
        if not resp.is_success:
            raise VoiceProviderError(
                f"Gemini audio transcription failed (HTTP {resp.status_code})",
                provider="gemini",
                status_code=resp.status_code,
                rate_limited=resp.status_code == 429,
                authentication_error=resp.status_code in (401, 403),
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        candidates = resp.json().get("candidates") or []
        parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
        if not text:
            raise VoiceProviderError("Gemini returned empty transcript.", provider="gemini")
        return STTResponse(
            text=text,
            provider="gemini",
            model="gemini-2.5-flash",
            latency_ms=max(1, int((time.monotonic() - t0) * 1000)),
        )

    async def _run_provider(
        self,
        prov: str,
        secrets: dict[str, str | None],
        req: STTRequest,
        *,
        language: str | None,
        locale: str,
        merged: dict[str, Any],
    ) -> STTResponse:
        if prov == "elevenlabs" and secrets.get("elevenlabs"):
            el = ElevenLabsProvider(
                VoiceProviderConfig(
                    name="elevenlabs",
                    priority=1,
                    enabled=True,
                    api_key=secrets["elevenlabs"],
                    timeout_ms=int(merged.get("timeoutMs", 30000)),
                )
            )
            stt_req = STTRequest(
                audio_bytes=req.audio_bytes,
                filename=req.filename,
                content_type=req.content_type,
                language=language,
                diarize=req.diarize,
                provider=req.provider,
            )
            return await el.transcribe_audio(stt_req)
        if prov == "fish-audio" and secrets.get("fish_audio_tts"):
            fish = FishAudioProvider(
                VoiceProviderConfig(
                    name="fish-audio",
                    priority=2,
                    enabled=True,
                    api_key=secrets["fish_audio_tts"],
                    timeout_ms=int(merged.get("timeoutMs", 30000)),
                )
            )
            stt_req = STTRequest(
                audio_bytes=req.audio_bytes,
                filename=req.filename,
                content_type=req.content_type,
                language=language,
                diarize=req.diarize,
                provider=req.provider,
            )
            return await fish.transcribe_audio(stt_req)
        if prov == "groq" and secrets.get("groq"):
            base_prompt = (
                WHISPER_HINGLISH_PROMPT
                if normalize_speech_locale(locale) in ("hinglish", "hi")
                else "Indian English. JARVIS, Life OS, Obsidian, Bengaluru, LinkedIn, Naukri, Next.js, FastAPI."
            )
            hint = (req.context_hint or "").strip()
            whisper_prompt = f"{base_prompt} Context: {hint[:200]}" if hint else base_prompt
            return await self._transcribe_groq(
                secrets["groq"] or "",
                req,
                language=language,
                prompt=whisper_prompt,
            )
        if prov == "gemini" and secrets.get("gemini"):
            base_gem = (
                GEMINI_HINGLISH_PROMPT
                if normalize_speech_locale(locale) in ("hinglish", "hi")
                else GEMINI_ENGLISH_PROMPT
            )
            hint = (req.context_hint or "").strip()
            gem_prompt = (
                f"{base_gem}\nConversation vocabulary/context: {hint[:240]}" if hint else base_gem
            )
            return await self._transcribe_gemini(
                secrets["gemini"] or "", req, prompt_text=gem_prompt
            )
        raise VoiceProviderError(f"STT provider '{prov}' not configured.", provider=prov)

    @staticmethod
    def _is_provider_configured(prov: str, secrets: dict[str, str | None]) -> bool:
        secret_map = {
            "elevenlabs": "elevenlabs",
            "fish-audio": "fish_audio_tts",
            "groq": "groq",
            "gemini": "gemini",
        }
        key = secret_map.get(prov)
        return bool(key and secrets.get(key))

    def _has_remaining_provider(
        self, order: list[str], current_idx: int, secrets: dict[str, str | None]
    ) -> bool:
        return any(self._is_provider_configured(p, secrets) for p in order[current_idx + 1 :])

    async def transcribe(self, request: STTRequest) -> STTResponse:
        """Transcribe audio with fallback and locale-aware provider ordering."""
        if not request.audio_bytes:
            raise VoiceProviderError(
                "Empty audio payload.", provider="none", status_code=400, retryable=False
            )

        settings_row = await get_jarvis_settings(self.db, create_if_missing=False)
        from app.core.config import get_settings

        secrets = await resolve_many_secrets(self.db, STT_SECRET_KEYS)
        for provider in ("gemini", "groq"):
            if not get_settings().allows_private(provider):
                secrets.pop(provider, None)
        raw_prefs = (
            settings_row.modelPreferences.get("voice")
            if settings_row and isinstance(settings_row.modelPreferences, dict)
            else None
        )
        merged = merge_voice_fallback_config(raw_prefs)
        speech_locale = str(merged.get("speechLocale") or DEFAULT_SPEECH_LOCALE)
        language_hint, locale = self._resolve_language(request, speech_locale)

        override_stt = merged["providerOverrides"].get("stt", "auto")
        req_prov = normalize_provider_name(request.provider) or (
            None if override_stt == "auto" else override_stt
        )

        base_order = list(merged.get("sttOrder") or DEFAULT_STT_ORDER)
        order: list[str] = []
        if req_prov and req_prov != "auto":
            order.append(req_prov)
        for item in stt_order_for_locale(locale, base_order):
            norm = normalize_provider_name(item) or item
            if norm not in order:
                order.append(norm)

        order = [prov for prov in order if prov not in merged["excludedProviders"]]
        # STT uses independent credentials. Keep explicit opt-outs and leave TTS policy alone.
        policy = raw_prefs.get("fallbackOn") if isinstance(raw_prefs, dict) else None
        allow_auth_fallback = not (
            isinstance(policy, dict) and policy.get("authenticationError") is False
        )
        auth_failures: list[str] = []
        last_err: VoiceProviderError | None = None
        hinglish_fallback: STTResponse | None = None
        attempted = 0
        for idx, prov in enumerate(order):
            if not self._is_provider_configured(prov, secrets):
                continue
            if attempted and (not merged["enabled"] or attempted > merged["maxFallbacks"]):
                break
            try:
                attempted += 1
                res = await self._run_provider(
                    prov,
                    secrets,
                    request,
                    language=language_hint,
                    locale=locale,
                    merged=merged,
                )
                script_mismatch = (locale == "en-IN" and has_indic_or_arabic_script(res.text)) or (
                    locale in ("hinglish", "hi") and has_arabic_script(res.text)
                )
                if is_misdetected_for_locale(locale, res.language_code) or script_mismatch:
                    logger.warning(
                        "STT '%s' mis-detected language %s for locale %s; retrying",
                        prov,
                        res.language_code,
                        locale,
                    )
                    continue
                # In Hinglish mode, Whisper with language=None can misclassify Indian-accented
                # English as Hindi and output Devanagari transliteration. Verify with a remaining
                # provider (e.g. Gemini) when available, keeping Groq's output as fallback.
                lang_primary = (res.language_code or "").strip().lower().split("-")[0]
                if (
                    locale == "hinglish"
                    and prov == "groq"
                    and (lang_primary in ("hi", "hindi") or has_indic_or_arabic_script(res.text))
                    and self._has_remaining_provider(order, idx, secrets)
                ):
                    logger.info(
                        "STT 'groq' returned Hindi/Devanagari in hinglish mode; verifying via fallback"
                    )
                    hinglish_fallback = res
                    continue
                res.fallback_count = attempted - 1
                await self._record_usage(prov, True)
                return res
            except VoiceProviderError as exc:
                last_err = exc
                await self._record_usage(prov, False)
                logger.warning("STT provider '%s' failed: %s", prov, exc)
                if exc.authentication_error:
                    auth_failures.append(prov)
                    if not allow_auth_fallback:
                        break
            except (httpx.HTTPError, OSError) as exc:
                last_err = VoiceProviderError(
                    f"STT {prov} network error: {exc}",
                    provider=prov,
                    network_error=True,
                    retryable=True,
                )
                await self._record_usage(prov, False)
                logger.warning("STT provider '%s' network error: %s", prov, exc)

        if hinglish_fallback is not None:
            await self._record_usage(hinglish_fallback.provider, True)
            return hinglish_fallback
        if auth_failures and last_err and last_err.authentication_error:
            names = ", ".join(auth_failures)
            raise VoiceProviderError(
                f"Speech recognition unavailable. Check the API key and access for {names} "
                "in Settings. Saved keys take priority over environment variables.",
                provider=last_err.provider,
                status_code=last_err.status_code,
                authentication_error=True,
                retryable=False,
            ) from last_err
        if last_err is not None:
            raise last_err
        raise VoiceProviderError(
            "No speech transcription API key available (configure ElevenLabs, Fish Audio, Groq, or Gemini in Settings).",
            provider="none",
            status_code=503,
            retryable=False,
        )

    async def get_realtime_stt_token(self) -> dict[str, Any]:
        """Mint single-use Scribe Realtime WS token for live browser captioning/calls."""
        secrets = await resolve_many_secrets(self.db, ["elevenlabs"])
        if secrets.get("elevenlabs"):
            el = ElevenLabsProvider(
                VoiceProviderConfig(
                    name="elevenlabs",
                    priority=1,
                    enabled=True,
                    api_key=secrets["elevenlabs"],
                )
            )
            token = await el.create_stt_realtime_token()
            return {
                "provider": "elevenlabs",
                "model": "scribe_v2_realtime",
                "token": token,
                "websocketUrl": (
                    "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
                    f"?model_id=scribe_v2_realtime&token={token}"
                ),
            }
        return {
            "provider": "browser-speech-recognition",
            "model": "web-speech-api",
            "token": "",
            "websocketUrl": "",
        }
