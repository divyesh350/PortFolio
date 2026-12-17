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
  consecutiveNetworkErrors: number;
}): boolean {
  if (opts.intentionalStop || !opts.listeningActive) return false;
  if (opts.consecutiveNetworkErrors >= 3) return false;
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
  captionsDegraded: boolean;
}

/** Tracks caption recognition errors and whether an onend should restart. */
export class SpeechRecognitionRestartState {
  intentionalStop = false;
  lastError: string | null = null;
  consecutiveNetworkErrors = 0;
  captionsDegraded = false;
  private restartAttempt = 0;

  markIntentionalStop(): void {
    this.intentionalStop = true;
  }

  prepareStart(): void {
    this.intentionalStop = false;
    this.consecutiveNetworkErrors = 0;
    this.captionsDegraded = false;
    this.lastError = null;
    this.restartAttempt = 0;
  }

  onError(code: string | undefined): string | null {
    const msg = captionErrorMessage(code);
    if (msg === "network") {
      this.consecutiveNetworkErrors += 1;
      this.lastError = "network";
      if (this.consecutiveNetworkErrors >= 3) {
        this.captionsDegraded = true;
      }
      return "network";
    }
    if (msg) {
      this.lastError = msg;
      this.consecutiveNetworkErrors = 0;
    }
    return msg;
  }

  onSuccessfulResult(): void {
    this.consecutiveNetworkErrors = 0;
    this.captionsDegraded = false;
    this.lastError = null;
    this.restartAttempt = 0;
  }

  onEnd(listeningActive: boolean): RecognitionRestartDecision {
    const shouldRestart = shouldScheduleRecognitionRestart({
      intentionalStop: this.intentionalStop,
      listeningActive,
      lastError: this.lastError,
      consecutiveNetworkErrors: this.consecutiveNetworkErrors,
    });
    if (!shouldRestart) {
      return {
        shouldRestart: false,
        delayMs: 0,
        error: this.lastError,
        captionsDegraded: this.captionsDegraded,
      };
    }
    const delayMs = recognitionRestartDelayMs(this.restartAttempt);
    this.restartAttempt += 1;
    return {
      shouldRestart: true,
      delayMs,
      error: this.lastError,
      captionsDegraded: this.captionsDegraded,
    };
  }

  resetAttempts(): void {
    this.restartAttempt = 0;
  }
}
