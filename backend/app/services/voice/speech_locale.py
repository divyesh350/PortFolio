"""
File: speech_locale.py
Description: Speech locale helpers for Indian English / Hinglish STT and browser captions.

Author: Divyesh
Created: 2026-12-16
"""

from __future__ import annotations

HINGLISH_STT_ORDER: list[str] = ["groq", "gemini", "fish-audio", "elevenlabs"]

# Whisper `prompt` is continuation context, not a negative instruction; keep it as a clean Hinglish sample.
WHISPER_HINGLISH_PROMPT = (
    "Hello JARVIS, aaj ka schedule, tasks, habits, budget aur Obsidian notes check karo. "
    "Log 500 rupees lunch and remind me at 6 PM."
)

GEMINI_HINGLISH_PROMPT = (
    "Transcribe the user's speech accurately for an Indian speaker. "
    "Use Hinglish: Hindi in Devanagari, English in Latin, mixed as spoken. "
    "Return ONLY the transcript text. Do not translate to Spanish or other languages."
)

# ISO-639-1 prefixes and Whisper verbose_json language names that indicate a mis-detection for Hinglish/Hindi.
_MISDETECT_LANG_TOKENS = frozenset(
    {
        "es",
        "spanish",
        "pt",
        "portuguese",
        "fr",
        "french",
        "de",
        "german",
        "it",
        "italian",
        "ja",
        "japanese",
        "ko",
        "korean",
        "zh",
        "chinese",
        "ar",
        "arabic",
        "ru",
        "russian",
        "nl",
        "dutch",
        "cy",
        "welsh",
        "gl",
        "galician",
        "ca",
        "catalan",
    }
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
    """Map UI speech locale to ISO-639-1 for provider APIs.

    Leave Hinglish unpinned (`None`) so English utterances like "Hello, JARVIS" are not
    forced through monolingual Hindi phonology while Whisper/Gemini still use Hinglish hints.
    """
    norm = normalize_speech_locale(locale)
    if norm == "hi":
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
    if primary in ("hi", "hindi", "en", "english", "ur", "urdu"):
        return False
    return primary in _MISDETECT_LANG_TOKENS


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
