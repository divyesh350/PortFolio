/**
 * @file speech-captions.ts
 * @description Testable helpers for Web Speech API caption lifecycle in live calls.
 */

export function captionErrorMessage(code: string | undefined): string | null {
  if (!code || code === "no-speech" || code === "aborted") return null;
  if (code === "network") return "network";
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "not-allowed";
  }
  return code;
}

export function shouldScheduleRecognitionRestart(opts: {
  intentionalStop: boolean;
  listeningActive: boolean;
  lastError: string | null;
}): boolean {
  if (opts.intentionalStop || !opts.listeningActive) return false;
  if (opts.lastError === "not-allowed") return false;
  return true;
}

export function recognitionRestartDelayMs(
  attempt: number,
  baseMs = 300,
): number {
  const safe = Math.max(0, attempt);
  return Math.min(4000, baseMs * 2 ** safe);
}

export interface RecognitionRestartDecision {
  shouldRestart: boolean;
  delayMs: number;
  error: string | null;
}

/** Tracks caption recognition errors and whether an onend should restart. */
export class SpeechRecognitionRestartState {
  intentionalStop = false;
  lastError: string | null = null;
  private restartAttempt = 0;

  markIntentionalStop(): void {
    this.intentionalStop = true;
  }

  prepareStart(): void {
    this.intentionalStop = false;
  }

  onError(code: string | undefined): string | null {
    const msg = captionErrorMessage(code);
    if (msg) this.lastError = msg;
    return msg;
  }

  onEnd(listeningActive: boolean): RecognitionRestartDecision {
    const shouldRestart = shouldScheduleRecognitionRestart({
      intentionalStop: this.intentionalStop,
      listeningActive,
      lastError: this.lastError,
    });
    if (!shouldRestart) {
      return {
        shouldRestart: false,
        delayMs: 0,
        error: this.lastError,
      };
    }
    const delayMs = recognitionRestartDelayMs(this.restartAttempt);
    this.restartAttempt += 1;
    return {
      shouldRestart: true,
      delayMs,
      error: this.lastError,
    };
  }

  resetAttempts(): void {
    this.restartAttempt = 0;
  }
}
