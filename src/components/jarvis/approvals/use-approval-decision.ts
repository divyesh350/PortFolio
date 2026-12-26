"use client";

import { decideProposalRequest } from "@/lib/proposal-decide";
import { useRef } from "react";

export function useApprovalDecision(proposalId: string) {
  const decisionLock = useRef(false);

  const tryBeginDecision = (revision: number) => {
    if (decisionLock.current) return false;
    decisionLock.current = true;
    void revision;
    return true;
  };

  const endDecision = () => {
    decisionLock.current = false;
  };

  const submitOrReconcile = async (binding: {
    revision: number;
    payloadHash: string;
  }) => {
    return decideProposalRequest(proposalId, "approve", binding);
  };

  return { tryBeginDecision, endDecision, submitOrReconcile, decisionLock };
}
