"use client";
import { useEffect, useRef } from "react";
import type { FallbackConfig } from "@/lib/voice-provider";
import type { useJarvisVoice } from "./use-jarvis-voice";
import type { BackgroundUpdateFrame } from "./use-jarvis-live-stream";

const phrases = {
  en: [
    "Hello. I'm here.",
    "Your background task is ready.",
    "A background task needs your input.",
    "A background task could not finish.",
  ],
  hi: [
    "नमस्ते, मैं यहाँ हूँ।",
    "आपका काम पूरा हो गया है।",
    "एक काम के लिए आपकी मदद चाहिए।",
    "एक काम पूरा नहीं हो सका।",
  ],
  gu: [
    "નમસ્તે, હું અહીં છું.",
    "તમારું કામ પૂરું થયું છે.",
    "એક કામ માટે તમારી મદદ જોઈએ છે.",
    "એક કામ પૂરું થઈ શક્યું નથી.",
  ],
};

export function useTaskPresence(
  voice: ReturnType<typeof useJarvisVoice>,
  profile: Partial<FallbackConfig>,
  subscribe: (fn: (frame: BackgroundUpdateFrame) => void) => () => void,
) {
  const { speakText, voiceState, speakEnabled } = voice;
  const recent = useRef(new Set<string>());
  const busy = useRef(false);
  useEffect(() => {
    if (
      !speakEnabled ||
      !profile.presence ||
      profile.presence === "silent" ||
      voiceState !== "idle"
    )
      return;
    const locale = profile.speechLocale?.split("-")[0];
    const lines = phrases[locale === "hi" || locale === "gu" ? locale : "en"];
    function say(index: number) {
      const h = new Date().getHours(),
        start = profile.quietStart ?? 22,
        end = profile.quietEnd ?? 7;
      const quiet = start > end ? h >= start || h < end : h >= start && h < end;
      if (
        quiet ||
        document.hidden ||
        busy.current ||
        !navigator.userActivation?.hasBeenActive
      )
        return false;
      busy.current = true;
      void speakText(lines[index] ?? "")
        .catch(() => {})
        .finally(() => {
          busy.current = false;
        });
      return true;
    }
    function greet() {
      const key = "jarvis.lastGreeting";
      try {
        const last = Number(localStorage.getItem(key));
        if (
          (Date.now() - last >= 14400000 ||
            new Date(last).toDateString() !== new Date().toDateString()) &&
          say(0)
        )
          localStorage.setItem(key, String(Date.now()));
      } catch {
        return;
      }
    }
    if (profile.presence === "companion")
      window.addEventListener("pointerup", greet, { once: true });
    const off = subscribe((frame) => {
      const key = frame.taskId + ":" + frame.state;
      if (!frame.taskId || recent.current.has(key)) return;
      const index =
        frame.state === "Ready"
          ? 1
          : frame.state === "Needs profile"
            ? 2
            : ["Failed", "Timed out", "Interrupted"].includes(frame.state)
              ? 3
              : 0;
      if (index && say(index)) {
        if (recent.current.size >= 100) recent.current.clear();
        recent.current.add(key);
      }
    });
    return () => {
      off();
      window.removeEventListener("pointerup", greet);
    };
  }, [voiceState, speakEnabled, profile, speakText, subscribe]);
}
