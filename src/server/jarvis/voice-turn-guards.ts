/**
 * @file voice-turn-guards.ts
 * @description Pure guards and end-of-speech state machine for live-call voice turns.
 *
 * @responsibilities
 * - Enforce server-side minimum speech duration (`MIN_LIVE_CALL_SPEECH_MS`).
 * - Guard client mic capture commits by session epoch.
 * - Compute hysteresis-based speech accumulation, gap tolerance, trailing silence commit,
 *   and 8-second hard capture cap for Live Call listening.
 *
 * @author Divyesh
 * @created 2026-11-25
 */

/** Minimum sustained speech the browser must report before Whisper runs (live call). */
export const MIN_LIVE_CALL_SPEECH_MS = 400;
export const LIVE_CALL_SPEECH_ON_RMS = 0.02;
export const LIVE_CALL_SPEECH_HOLD_RMS = 0.012;
export const LIVE_CALL_GAP_TOLERANCE_MS = 150;
/** Gap bridge while speech is accumulating but not yet armed (slow multi-word commands). */
export const LIVE_CALL_PREARM_GAP_TOLERANCE_MS = 300;
export const LIVE_CALL_TRAILING_SILENCE_MS = 450;
export const LIVE_CALL_MAX_CLIP_MS = 8000;

export interface LiveCallSpeechGateOptions {
  /** User tapped Send on the reactor — skip duration gate. */
  manualSend?: boolean;
}

export interface VoiceEndpointState {
  startedAtMs: number;
  lastFrameAtMs: number;
  inSpeech: boolean;
  accumulatedSpeechMs: number;
  belowHoldMs: number;
  silenceAfterArmedMs: number;
  armed: boolean;
}

export interface VoiceEndpointStepResult {
  state: VoiceEndpointState;
  shouldCommit: boolean;
  reason: "silence" | "max_duration" | null;
}

/**
 * Creates initial end-of-speech detection state when the mic starts listening.
 */
export function createVoiceEndpointState(startedAtMs = 0): VoiceEndpointState {
  return {
    startedAtMs,
    lastFrameAtMs: startedAtMs,
    inSpeech: false,
    accumulatedSpeechMs: 0,
    belowHoldMs: 0,
    silenceAfterArmedMs: 0,
    armed: false,
  };
}

/**
 * Advances live-call end-of-speech state for one RMS frame using hysteresis:
 * - Enters speech at RMS >= 0.02, holds at RMS >= 0.012.
 * - Preserves accumulated speech across gaps shorter than 150ms.
 * - Arms auto-send once accumulated speech reaches 400ms.
 * - Commits after 450ms below hold threshold or 8s total clip length once armed.
 */
export function stepVoiceEndpoint(
  state: VoiceEndpointState,
  rms: number,
  nowMs: number,
  options?: { autoSend?: boolean },
): VoiceEndpointStepResult {
  const autoSend = options?.autoSend ?? true;
  const dtMs = Math.max(0, nowMs - state.lastFrameAtMs);
  const elapsedMs = Math.max(0, nowMs - state.startedAtMs);

  const inSpeech = state.inSpeech
    ? rms >= LIVE_CALL_SPEECH_HOLD_RMS
    : rms >= LIVE_CALL_SPEECH_ON_RMS;

  let accumulatedSpeechMs = state.accumulatedSpeechMs;
  let belowHoldMs = state.belowHoldMs;
  let silenceAfterArmedMs = state.silenceAfterArmedMs;
  let armed = state.armed;

  if (inSpeech) {
    accumulatedSpeechMs += dtMs;
    belowHoldMs = 0;
    silenceAfterArmedMs = 0;
    if (!armed && accumulatedSpeechMs >= MIN_LIVE_CALL_SPEECH_MS) {
      armed = true;
    }
  } else {
    belowHoldMs += dtMs;
    if (!armed) {
      const gapLimit =
        accumulatedSpeechMs > 0
          ? LIVE_CALL_PREARM_GAP_TOLERANCE_MS
          : LIVE_CALL_GAP_TOLERANCE_MS;
      if (belowHoldMs >= gapLimit) {
        accumulatedSpeechMs = 0;
      }
    } else {
      silenceAfterArmedMs += dtMs;
    }
  }

  let shouldCommit = false;
  let reason: "silence" | "max_duration" | null = null;

  if (armed && autoSend) {
    if (silenceAfterArmedMs >= LIVE_CALL_TRAILING_SILENCE_MS) {
      shouldCommit = true;
      reason = "silence";
    } else if (elapsedMs >= LIVE_CALL_MAX_CLIP_MS) {
      shouldCommit = true;
      reason = "max_duration";
    }
  }

  return {
    state: {
      startedAtMs: state.startedAtMs,
      lastFrameAtMs: nowMs,
      inSpeech,
      accumulatedSpeechMs,
      belowHoldMs,
      silenceAfterArmedMs,
      armed,
    },
    shouldCommit,
    reason,
  };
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
