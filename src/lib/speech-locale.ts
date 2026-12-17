/**
 * @file speech-locale.ts
 * @description Speech locale helpers for Indian English / Hinglish voice UX.
 */

export type SpeechLocale = "en-IN" | "hinglish" | "hi";

export const DEFAULT_SPEECH_LOCALE: SpeechLocale = "en-IN";

export function normalizeSpeechLocale(
  raw: string | null | undefined,
): SpeechLocale {
  if (!raw) return DEFAULT_SPEECH_LOCALE;
  const cleaned = raw.trim().toLowerCase().replace("_", "-");
  if (cleaned === "hinglish") return "hinglish";
  if (cleaned === "hi" || cleaned.startsWith("hi-")) return "hi";
  if (cleaned === "en" || cleaned.startsWith("en-")) return "en-IN";
  return DEFAULT_SPEECH_LOCALE;
}

export function browserRecognitionBcp47(locale: SpeechLocale | string): string {
  const norm = normalizeSpeechLocale(locale);
  // Web Speech API is monolingual: hi-IN turns English speech into Devanagari,
  // so keep both en-IN and hinglish on en-IN for live captions.
  return norm === "hi" ? "hi-IN" : "en-IN";
}

export function sttIso6391(locale: SpeechLocale | string): string | undefined {
  const norm = normalizeSpeechLocale(locale);
  if (norm === "hi") return "hi";
  if (norm === "en-IN") return "en";
  return undefined;
}

export function hasDevanagariOrArabicScript(text: string): boolean {
  return /[\u0900-\u097F\u0600-\u06FF]/.test(text);
}

export const SPEECH_LOCALE_OPTIONS: Array<{ id: SpeechLocale; label: string }> =
  [
    { id: "en-IN", label: "English (India)" },
    { id: "hinglish", label: "Hinglish (Hindi + English)" },
    { id: "hi", label: "Hindi" },
  ];

export function reliableBrowserFinal(
  locale: SpeechLocale,
  final: string,
  accumulated: string,
  confidence?: number,
) {
  return (
    locale === "en-IN" &&
    final === accumulated &&
    final.trim().length >= 2 &&
    typeof confidence === "number" &&
    confidence >= 0.78 &&
    confidence <= 1 &&
    !hasDevanagariOrArabicScript(final)
  );
}
