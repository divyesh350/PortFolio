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

export const WEBSPEECH_FAST_PATH_MIN_CHARS = 2;
export const WEBSPEECH_FAST_PATH_MIN_CONFIDENCE = 0.8;
export const WEBSPEECH_HIGH_STAKES_MIN_CONFIDENCE = 0.88;
export const VOICE_REPLY_HEADER_MAX_CHARS = 1200;

const HIGH_STAKES_MUTATION_RE =
  /(?:₹|\brs\.?\b|\binr\b|\brupees?\b|\bpaise\b|\blakh\b|\bcrore\b|\bloan\b|\bemi\b|\bexpense\b|\bspent\b|\bpaid\b|\bpayment\b|\bapprove\b|\bconfirm\b|\bdelete\b|\breset\b|\bvoid\b|\btarget\b|\bgoal\b|\bschedule\b|\bremind(?:er)?\b|\d[\d,.]*)/i;

// Catches fragmented letter-by-letter ASR glitches like "a b c" or "s s s".
const REPEATED_SINGLE_LETTER_FRAGMENTS_RE =
  /(?:^|\s)[a-z](?:\s+[a-z]){2,}(?=\s|$)/i;

export interface WebSpeechGateInput {
  transcript: string;
  confidence?: number | null;
  alternatives?: string[];
  speechSupported?: boolean;
  hadSpeechError?: boolean;
}

export interface WebSpeechGateDecision {
  useFastPath: boolean;
  reason:
    | "fast_path"
    | "unsupported"
    | "speech_error"
    | "empty_or_short"
    | "uncertain_zero_confidence"
    | "low_confidence"
    | "high_stakes_low_confidence"
    | "repeated_letter_fragments";
  normalizedTranscript: string;
  confidence: number;
}

/**
 * Decides whether a browser Web Speech final transcript passes confidence and clarity gates
 * for the zero-audio JSON fast path, or must fall back to Groq Whisper audio upload.
 */
export function evaluateWebSpeechTranscript(
  input: WebSpeechGateInput,
): WebSpeechGateDecision {
  const normalizedTranscript = input.transcript.replace(/\s+/g, " ").trim();
  const confidence =
    typeof input.confidence === "number" && Number.isFinite(input.confidence)
      ? Math.max(0, Math.min(1, input.confidence))
      : 0;

  if (input.speechSupported === false) {
    return {
      useFastPath: false,
      reason: "unsupported",
      normalizedTranscript,
      confidence,
    };
  }

  if (input.hadSpeechError) {
    return {
      useFastPath: false,
      reason: "speech_error",
      normalizedTranscript,
      confidence,
    };
  }

  if (normalizedTranscript.length < WEBSPEECH_FAST_PATH_MIN_CHARS) {
    return {
      useFastPath: false,
      reason: "empty_or_short",
      normalizedTranscript,
      confidence,
    };
  }

  if (REPEATED_SINGLE_LETTER_FRAGMENTS_RE.test(normalizedTranscript)) {
    return {
      useFastPath: false,
      reason: "repeated_letter_fragments",
      normalizedTranscript,
      confidence,
    };
  }

  // Chrome sometimes emits confidence === 0 even on degraded recognition results.
  if (confidence === 0) {
    return {
      useFastPath: false,
      reason: "uncertain_zero_confidence",
      normalizedTranscript,
      confidence,
    };
  }

  if (confidence < WEBSPEECH_FAST_PATH_MIN_CONFIDENCE) {
    return {
      useFastPath: false,
      reason: "low_confidence",
      normalizedTranscript,
      confidence,
    };
  }

  if (
    HIGH_STAKES_MUTATION_RE.test(normalizedTranscript) &&
    confidence < WEBSPEECH_HIGH_STAKES_MIN_CONFIDENCE
  ) {
    return {
      useFastPath: false,
      reason: "high_stakes_low_confidence",
      normalizedTranscript,
      confidence,
    };
  }

  return {
    useFastPath: true,
    reason: "fast_path",
    normalizedTranscript,
    confidence,
  };
}

/**
 * Builds a compact phonetic candidate hint when Web Speech has multiple hypotheses
 * and confidence is below 0.90.
 */
export function buildAsrAlternativesHint(
  transcript: string,
  alternatives?: string[],
  confidence?: number | null,
): string | undefined {
  if (!alternatives || alternatives.length <= 1) {
    return undefined;
  }
  if (
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence >= 0.9
  ) {
    return undefined;
  }

  const cleanPrimary = transcript.replace(/\s+/g, " ").trim().toLowerCase();
  const candidates: string[] = [];
  const seen = new Set<string>();

  for (const rawAlt of alternatives) {
    const clean = rawAlt.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(clean.slice(0, 120).replace(/"/g, "'"));
    if (candidates.length >= 3) break;
  }

  if (
    candidates.length <= 1 &&
    (candidates.length === 0 || candidates[0]!.toLowerCase() === cleanPrimary)
  ) {
    return undefined;
  }

  return `[ASR alternatives: ${candidates.map((c) => `"${c}"`).join(" | ")}]`;
}
