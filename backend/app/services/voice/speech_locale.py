"""
File: speech_locale.py
Description: Speech locale helpers for Indian English / Hinglish STT and browser captions.

Author: Divyesh
Created: 2026-12-16
"""

from __future__ import annotations

import re

DEFAULT_SPEECH_LOCALE = "en-IN"

HINGLISH_STT_ORDER: list[str] = ["groq", "gemini", "fish-audio", "elevenlabs"]

# Whisper `prompt` is continuation context, not a negative instruction; keep it English-first
# so Whisper with language=None does not get biased toward Hindi on Indian English audio.
WHISPER_HINGLISH_PROMPT = (
    "Hello JARVIS, check my schedule, tasks, habits, budget, and Obsidian notes. "
    "Log 500 rupees lunch and remind me at 6 PM."
)

GEMINI_ENGLISH_PROMPT = (
    "Transcribe the user's speech accurately in English (Latin script). "
    "Never transliterate English words into Devanagari or translate into other languages. "
    "Return ONLY the transcript text."
)

GEMINI_HINGLISH_PROMPT = (
    "Transcribe the user's speech verbatim for an Indian speaker. "
    "Keep all English words and English sentences strictly in English (Latin script); "
    "never transliterate English words into Devanagari. "
    "Write Hindi words in Devanagari or Romanized Hinglish only when Hindi is actually spoken. "
    "Return ONLY the transcript text. Do not translate to Spanish or other languages."
)

_INDIC_OR_ARABIC_RE = re.compile(r"[\u0900-\u097F\u0600-\u06FF]")
_ARABIC_SCRIPT_RE = re.compile(r"[\u0600-\u06FF]")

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
        "ur",
        "urdu",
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


def has_indic_or_arabic_script(text: str) -> bool:
    """Return True if text contains Devanagari or Arabic/Urdu script characters."""
    return bool(_INDIC_OR_ARABIC_RE.search(text or ""))


def has_arabic_script(text: str) -> bool:
    """Return True if text contains Arabic/Urdu script characters."""
    return bool(_ARABIC_SCRIPT_RE.search(text or ""))


def normalize_speech_locale(raw: str | None) -> str:
    """Return one of: en-IN, hinglish, hi."""
    if not raw:
        return DEFAULT_SPEECH_LOCALE
    cleaned = raw.strip().lower().replace("_", "-")
    if cleaned == "hinglish":
        return "hinglish"
    if cleaned == "hi" or cleaned.startswith("hi-"):
        return "hi"
    if cleaned == "en" or cleaned.startswith("en-"):
        return "en-IN"
    return DEFAULT_SPEECH_LOCALE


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
    if norm == "hi":
        return "hi-IN"
    return "en-IN"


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
    primary = language_code.strip().lower().split("-")[0]
    if norm == "en-IN":
        return primary not in ("en", "english")
    if norm not in ("hinglish", "hi"):
        return False
    if primary in ("hi", "hindi", "en", "english"):
        return False
    return primary in _MISDETECT_LANG_TOKENS


def elevenlabs_agent_language(locale: str) -> str:
    norm = normalize_speech_locale(locale)
    if norm == "hi":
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
