/**
 * @file kokoro-client-provider.ts
 * @description Client-side Kokoro-82M WebWorker fallback adapter.
 *              Communicates with `src/workers/kokoro-tts.worker.ts` without
 *              bundling kokoro-js onto the main thread.
 */

"use client";

import type { ClientVoiceProvider } from "@/lib/voice-provider";

export class KokoroClientProvider implements ClientVoiceProvider {
  readonly name = "kokoro" as const;
  readonly priority = 90;
  private worker: Worker | null = null;
  private supportedCache: boolean | null = null;

  private getWorker(): Worker | null {
    if (typeof window === "undefined" || typeof Worker === "undefined") {
      return null;
    }
    if (!this.worker) {
      try {
        this.worker = new Worker(
          new URL("../../workers/kokoro-tts.worker.ts", import.meta.url),
        );
      } catch {
        return null;
      }
    }
    return this.worker;
  }

  async isAvailable(): Promise<boolean> {
    if (this.supportedCache !== null) return this.supportedCache;
    const worker = this.getWorker();
    if (!worker) {
      this.supportedCache = false;
      return false;
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        resolve(false);
      }, 600);
      const handler = (
        ev: MessageEvent<{ type?: string; engine?: string }>,
      ) => {
        if (ev.data?.type === "ready") {
          window.clearTimeout(timer);
          worker.removeEventListener("message", handler);
          // Stub worker reports engine='kokoro-stub' until kokoro-js loads
          const ready = ev.data.engine !== "kokoro-stub";
          this.supportedCache = ready;
          resolve(ready);
        }
      };
      worker.addEventListener("message", handler);
      worker.postMessage({ type: "ping" });
    });
  }

  async speak(
    text: string,
    opts?: {
      onEnd?: () => void;
      onError?: () => void;
      signal?: AbortSignal;
    },
  ): Promise<boolean> {
    const worker = this.getWorker();
    if (!worker || opts?.signal?.aborted) {
      return false;
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        worker.removeEventListener("message", handler);
        resolve(false);
      }, 4000);

      const handler = (
        ev: MessageEvent<{ type?: string; audioUrl?: string }>,
      ) => {
        if (ev.data?.type === "unsupported") {
          window.clearTimeout(timer);
          worker.removeEventListener("message", handler);
          this.supportedCache = false;
          resolve(false);
          return;
        }
        if (ev.data?.type === "audio" && ev.data.audioUrl) {
          window.clearTimeout(timer);
          worker.removeEventListener("message", handler);
          const audio = new Audio(ev.data.audioUrl);
          audio.onended = () => opts?.onEnd?.();
          audio.onerror = () => opts?.onError?.();
          void audio
            .play()
            .then(() => resolve(true))
            .catch(() => resolve(false));
        }
      };
      worker.addEventListener("message", handler);
      worker.postMessage({ type: "synthesize", text });
    });
  }

  stop(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
