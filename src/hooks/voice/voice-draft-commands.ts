const LOOKS_GOOD =
  /^\s*(?:looks good|looks fine|that looks good|that's good|thats good)\s*[.!]?\s*$/i;

export function isLooksGoodCommand(text: string): boolean {
  return LOOKS_GOOD.test(text);
}

export function shouldApplyVoiceTranscript(isFinal: boolean): boolean {
  return isFinal;
}

export function focusApproveControl(proposalId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("jarvis:focus-approve", {
      detail: proposalId ? { proposalId } : undefined,
    }),
  );
}
