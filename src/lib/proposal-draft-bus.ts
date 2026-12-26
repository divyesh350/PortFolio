export const PROPOSAL_DRAFT_EVENT = "jarvis:proposal-draft";

export interface ProposalDraftBroadcast {
  proposalId: string;
  sourceId: string;
  revision: number;
  after: Record<string, unknown>;
  dirty: boolean;
}

const listeners = new Set<(detail: ProposalDraftBroadcast) => void>();

export function publishProposalDraft(detail: ProposalDraftBroadcast): void {
  for (const listener of listeners) listener(detail);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ProposalDraftBroadcast>(PROPOSAL_DRAFT_EVENT, { detail }),
  );
}

export function subscribeProposalDraft(
  handler: (detail: ProposalDraftBroadcast) => void,
): () => void {
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}
