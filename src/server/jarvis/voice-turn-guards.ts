/**
 * @file voice-turn-guards.ts
 * @description Pure guards for live-call voice turns (client-reported speech duration).
 */

/** Minimum sustained speech the browser must report before Whisper runs (live call). */
export const MIN_LIVE_CALL_SPEECH_MS = 400;

export interface LiveCallSpeechGateOptions {
  /** User tapped Send on the reactor — skip duration gate. */
  manualSend?: boolean;
}

/**
 * Returns whether a live-call upload should proceed based on client `speechMs`.
 * Missing `speechMs` (e.g. Telegram) is always allowed.
 */
export function isLiveCallSpeechDurationSufficient(
  speechMs: number | undefined,
  options?: LiveCallSpeechGateOptions,
): boolean {
  if (options?.manualSend) return true;
  if (speechMs === undefined) return true;
  if (!Number.isFinite(speechMs) || speechMs < 0) return false;
  return speechMs >= MIN_LIVE_CALL_SPEECH_MS;
}

/**
 * Mirrors the client mic epoch gate: uploads run only when the session epoch
 * still matches and the stop was an intentional commit (silence timer or Send).
 */
export function isMicCaptureUploadAllowed(
  sessionEpoch: number,
  liveEpoch: number,
  committed: boolean,
): boolean {
  return committed && sessionEpoch === liveEpoch;
}
