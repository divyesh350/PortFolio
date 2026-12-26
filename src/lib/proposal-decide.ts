export interface ProposalDecisionBinding {
  revision?: number;
  payloadHash?: string;
}

export async function loadProposalBinding(
  proposalId: string,
  _fallback?: ProposalDecisionBinding,
): Promise<{ revision: number; payloadHash: string }> {
  const res = await fetch(
    `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
  );
  if (!res.ok) {
    throw new Error("Could not load the current approval revision.");
  }
  const detail = (await res.json()) as {
    revision?: number;
    payloadHash?: string;
  };
  if (!detail.revision || !detail.payloadHash)
    throw new Error("The server did not return a review binding.");
  return { revision: detail.revision, payloadHash: detail.payloadHash };
}

export async function decideProposalRequest(
  proposalId: string,
  action: "approve" | "reject",
  fallback?: ProposalDecisionBinding,
): Promise<Response> {
  const reviewed =
    fallback?.revision && fallback.payloadHash
      ? { revision: fallback.revision, payloadHash: fallback.payloadHash }
      : null;
  const binding =
    action === "approve"
      ? (reviewed ?? (await loadProposalBinding(proposalId)))
      : {
          revision: fallback?.revision ?? 1,
          payloadHash: fallback?.payloadHash ?? "",
        };
  const idempotencyKey = `${action}-${proposalId}-${binding.revision}`;
  return fetch(
    `/api/jarvis/proposals/${encodeURIComponent(proposalId)}/decide`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        action,
        revision: binding.revision,
        payloadHash: binding.payloadHash || undefined,
        idempotencyKey,
      }),
    },
  );
}

export async function batchDecideProposals(
  proposalIds: string[],
  action: "approve" | "reject",
): Promise<Response> {
  const items = await Promise.all(
    proposalIds.map(async (proposalId) => {
      const binding =
        action === "approve"
          ? await loadProposalBinding(proposalId)
          : { revision: 1, payloadHash: "" };
      return {
        proposalId,
        revision: binding.revision,
        payloadHash: binding.payloadHash || undefined,
        idempotencyKey: `${action}-${proposalId}-${binding.revision}`,
      };
    }),
  );
  return fetch("/api/jarvis/proposals/batch-decide", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proposalIds, items, action }),
  });
}
