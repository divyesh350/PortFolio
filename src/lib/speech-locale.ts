/**
 * @file speech-locale.ts
 * @description Speech locale helpers for Hinglish / Indian English voice UX.
 */

export type SpeechLocale = "hinglish" | "hi" | "en-IN";

export function normalizeSpeechLocale(
  raw: string | null | undefined,
): SpeechLocale {
  if (!raw) return "hinglish";
  const cleaned = raw.trim().toLowerCase().replace("_", "-");
  if (cleaned === "hinglish") return "hinglish";
  if (cleaned === "hi" || cleaned === "hi-in") return "hi";
  if (cleaned === "en-in" || cleaned === "en") return "en-IN";
  return "hinglish";
}

export function browserRecognitionBcp47(locale: SpeechLocale | string): string {
  const norm = normalizeSpeechLocale(locale);
  return norm === "en-IN" ? "en-IN" : "hi-IN";
}

export function sttIso6391(locale: SpeechLocale | string): string | undefined {
  const norm = normalizeSpeechLocale(locale);
  if (norm === "hinglish" || norm === "hi") return "hi";
  if (norm === "en-IN") return "en";
  return undefined;
}

export const SPEECH_LOCALE_OPTIONS: Array<{ id: SpeechLocale; label: string }> =
  [
    { id: "hinglish", label: "Hinglish (Hindi + English)" },
    { id: "hi", label: "Hindi" },
    { id: "en-IN", label: "English (India)" },
  ];
