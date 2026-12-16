"""
File: speech_locale.py
Description: Speech locale helpers for Indian English / Hinglish STT and browser captions.

Author: Divyesh
Created: 2026-12-16
"""

from __future__ import annotations

HINGLISH_STT_ORDER: list[str] = ["groq", "gemini", "fish-audio", "elevenlabs"]

WHISPER_HINGLISH_PROMPT = (
    "The speaker is Indian. Transcribe in Hinglish: Hindi words in Devanagari script "
    "and English words in Latin letters as spoken. Do not translate. "
    "Never output Spanish, Portuguese, or French unless explicitly spoken."
)

GEMINI_HINGLISH_PROMPT = (
    "Transcribe the user's speech accurately for an Indian speaker. "
    "Use Hinglish: Hindi in Devanagari, English in Latin, mixed as spoken. "
    "Return ONLY the transcript text. Do not translate to Spanish or other languages."
)

# ISO-639-1 prefixes that indicate a mis-detection for Hinglish/Hindi primary use.
_MISDETECT_LANG_PREFIXES = frozenset(
    {"es", "pt", "fr", "de", "it", "ja", "ko", "zh", "ar", "ru", "nl"}
)


def normalize_speech_locale(raw: str | None) -> str:
    """Return one of: hinglish, hi, en-IN."""
    if not raw:
        return "hinglish"
    cleaned = raw.strip().lower().replace("_", "-")
    if cleaned in ("hinglish", "hi-in", "hi"):
        return "hinglish" if cleaned == "hinglish" else "hi"
    if cleaned in ("en-in", "en"):
        return "en-IN"
    return "hinglish"


def stt_iso6391(locale: str) -> str | None:
    """Map UI speech locale to ISO-639-1 for provider APIs."""
    norm = normalize_speech_locale(locale)
    if norm in ("hinglish", "hi"):
        return "hi"
    if norm == "en-IN":
        return "en"
    return None


def browser_recognition_bcp47(locale: str) -> str:
    """BCP-47 tag for browser SpeechRecognition captions only."""
    norm = normalize_speech_locale(locale)
    if norm == "en-IN":
        return "en-IN"
    return "hi-IN"


def stt_order_for_locale(locale: str, default_order: list[str]) -> list[str]:
    """Prefer fast hinted providers for Hinglish before unguided Scribe."""
    norm = normalize_speech_locale(locale)
    if norm in ("hinglish", "hi"):
        merged: list[str] = []
        for item in HINGLISH_STT_ORDER:
            if item not in merged:
                merged.append(item)
        for item in default_order:
            if item not in merged:
                merged.append(item)
        return merged
    return list(default_order)


def is_misdetected_for_locale(locale: str, language_code: str | None) -> bool:
    """True when provider-reported language conflicts with user's locale."""
    if not language_code:
        return False
    norm = normalize_speech_locale(locale)
    if norm not in ("hinglish", "hi"):
        return False
    primary = language_code.strip().lower().split("-")[0]
    if primary in ("hi", "en", "ur"):
        return False
    return primary in _MISDETECT_LANG_PREFIXES


def elevenlabs_agent_language(locale: str) -> str:
    norm = normalize_speech_locale(locale)
    if norm in ("hinglish", "hi"):
        return "hi"
    return "en"


def is_plausible_elevenlabs_voice_id(voice_id: str | None) -> bool:
    """Reject Edge/Murf-style names mistakenly saved as ElevenLabs voice ids."""
    if not voice_id or not voice_id.strip():
        return False
    vid = voice_id.strip()
    if "Neural" in vid or vid.startswith("en-"):
        return False
    return len(vid) >= 8
