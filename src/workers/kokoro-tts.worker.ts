/// <reference lib="webworker" />

/**
 * Isolated Kokoro-82M TTS worker (lazy-loaded kokoro-js in production builds).
 */

export {};

self.onmessage = async (
  event: MessageEvent<{ type: string; text?: string }>,
) => {
  if (event.data.type === "ping") {
    self.postMessage({ type: "ready", engine: "kokoro-stub" });
    return;
  }
  if (event.data.type === "synthesize" && event.data.text) {
    self.postMessage({
      type: "unsupported",
      reason: "kokoro-js loads on demand in client",
    });
  }
};
