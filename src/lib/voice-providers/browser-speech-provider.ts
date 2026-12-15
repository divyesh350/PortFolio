/**
 * @file browser-speech-provider.ts
 * @description Last-resort client-side speech synthesis via `window.speechSynthesis`.
 */

"use client";

import type { ClientVoiceProvider } from "@/lib/voice-provider";

export class BrowserSpeechProvider implements ClientVoiceProvider {
  readonly name = "browser-speech-synthesis" as const;
  readonly priority = 100;

  async isAvailable(): Promise<boolean> {
    return typeof window !== "undefined" && "speechSynthesis" in window;
  }

  async speak(
    text: string,
    opts?: {
      rate?: number;
      onEnd?: () => void;
      onError?: () => void;
      signal?: AbortSignal;
    },
  ): Promise<boolean> {
    if (!(await this.isAvailable()) || opts?.signal?.aborted) {
      return false;
    }
    const clean = text.trim().slice(0, 600);
    if (!clean) return false;

    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(clean);
    if (opts?.rate) {
      utt.rate = Math.max(0.5, Math.min(2.0, opts.rate));
    }
    utt.onend = () => opts?.onEnd?.();
    utt.onerror = () => opts?.onError?.();
    window.speechSynthesis.speak(utt);
    return true;
  }

  stop(): void {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }
}
