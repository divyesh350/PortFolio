"use client";

import { decideProposalRequest } from "@/lib/proposal-decide";
import { useRef, useState } from "react";

export function useApprovalDecision(proposalId: string) {
  const decisionLock = useRef(false);
  const [uncertain, setUncertain] = useState(false);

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
    try {
      const res = await decideProposalRequest(proposalId, "approve", binding);
      setUncertain(false);
      return res;
    } catch (error) {
      setUncertain(true);
      throw error;
    }
  };

  const reconcileStatus = async (): Promise<{
    status?: string;
    executionReceipt?: {
      status?: string;
      result?: { id?: string; ok?: boolean };
    } | null;
  } | null> => {
    try {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
        { cache: "no-store" },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as {
        status?: string;
        executionReceipt?: {
          status?: string;
          result?: { id?: string; ok?: boolean };
        } | null;
      };
      if (body.status && body.status !== "executing") {
        setUncertain(false);
      }
      return body;
    } catch {
      return null;
    }
  };

  return {
    tryBeginDecision,
    endDecision,
    submitOrReconcile,
    reconcileStatus,
    uncertain,
    decisionLock,
  };
}
