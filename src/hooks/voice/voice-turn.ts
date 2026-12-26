import {
  focusApproveControl,
  isLooksGoodCommand,
  shouldApplyVoiceTranscript,
} from "./voice-draft-commands";

const STOP_SPEAKING =
  /^(stop talking|stop speaking|चुप रहो|બોલવાનું બંધ કરો)[.!]?$/i;

export function isStopSpeakingCommand(text: string): boolean {
  return STOP_SPEAKING.test(text.trim());
}

export function applyFinalVoiceTranscript(
  transcript: string,
  isFinal: boolean,
): {
  apply: boolean;
  focusApprove: boolean;
} {
  if (!shouldApplyVoiceTranscript(isFinal)) {
    return { apply: false, focusApprove: false };
  }
  const trimmed = transcript.trim();
  if (!trimmed) return { apply: false, focusApprove: false };
  const focusApprove = isLooksGoodCommand(trimmed);
  if (focusApprove) focusApproveControl();
  return { apply: true, focusApprove };
}

export function shouldDropIncompleteGeneration(
  cancelled: boolean,
  aborted: boolean,
): boolean {
  return cancelled || aborted;
}

export function interruptPlayback(opts: {
  stopPlayback: () => void;
  abortTurn?: () => void;
}): void {
  opts.abortTurn?.();
  opts.stopPlayback();
}

export function createTurnId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `turn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
