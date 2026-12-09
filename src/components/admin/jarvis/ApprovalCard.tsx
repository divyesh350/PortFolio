/**
 * @file ApprovalCard.tsx
 * @description Universal monochrome human-in-the-loop ApprovalCard rendered across
 *              Text Chat (`/admin/chat`), Live Voice Call (`LiveCallStageV2`),
 *              Live Browser Dock (`LiveBrowserDock`), and Notification Center.
 *
 * @responsibilities
 * - Display clear message title, risk level badge, structured payload preview, and expiry.
 * - Execute idempotent decisions (`approve` / `reject` / `modify`) via
 *   `POST /api/jarvis/approvals/{id}/decide`.
 * - Broadcast local decision sync & invalidate React Query state snapshots.
 *
 * @dependencies
 * - @tanstack/react-query: useQueryClient
 * - @/hooks/use-approval-sync: broadcastLocalApprovalDecision
 * - @/hooks/use-mounted-now-ms: useMountedNowMs
 * - @/lib/ist-format: formatProposalExpiryHint
 * - @/components/ui/badge, @/components/ui/button, @/components/ui/input
 *
 * @usedBy
 * - src/components/admin/chat/CommandChatV9.tsx
 * - src/components/admin/jarvis/live-call-drawer.tsx
 * - src/components/admin/browser/LiveBrowserDock.tsx
 * - src/components/admin/notifications/notification-center.tsx
 *
 * @author Divyesh
 * @created 2026-12-09
 */

"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Pencil, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { broadcastLocalApprovalDecision } from "@/hooks/use-approval-sync";
import { useMountedNowMs } from "@/hooks/use-mounted-now-ms";
import { cn } from "@/lib/cn";
import { formatProposalExpiryHint } from "@/lib/ist-format";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";

export type ApprovalRiskLevel = "HIGH" | "MEDIUM" | "LOW";

export function getApprovalRiskLevel(kind: string): ApprovalRiskLevel {
  if (
    kind === "delete_calendar_event" ||
    kind === "browser_apply_submit" ||
    kind === "reset_loan_payments" ||
    kind === "log_loan_payment"
  ) {
    return "HIGH";
  }
  if (
    kind === "log_expense" ||
    kind === "finance_entry" ||
    kind === "void_finance_entry" ||
    kind === "browser_web_action" ||
    kind === "browser_apply_plan" ||
    kind === "goal_blueprint" ||
    kind === "update_goal" ||
    kind === "goal_update"
  ) {
    return "MEDIUM";
  }
  return "LOW";
}

function formatPayloadPreview(payload: unknown): Array<[string, string]> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const rows: Array<[string, string]> = [];
  for (const [key, val] of Object.entries(payload as Record<string, unknown>)) {
    if (
      val === null ||
      val === undefined ||
      key === "sessionId" ||
      key === "goalId" ||
      key === "entryId"
    ) {
      continue;
    }
    if (
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      const str = String(val).trim();
      if (str) rows.push([key, str.slice(0, 80)]);
    }
    if (rows.length >= 4) break;
  }
  return rows;
}

export interface ApprovalCardProps {
  proposal: JarvisProposalRecord;
  channel?: "web" | "voice" | "browser" | "notification";
  compact?: boolean;
  allowModify?: boolean;
  externalBusy?: boolean;
  resolvedStatus?: "approved" | "rejected" | null;
  resolvedAt?: string | null;
  onDecided?: (result: {
    proposalId: string;
    status: "approved" | "rejected";
    mutatedDomains: string[];
  }) => void;
}

export function ApprovalCard({
  proposal,
  channel = "web",
  compact = false,
  allowModify = true,
  externalBusy = false,
  resolvedStatus = null,
  resolvedAt = null,
  onDecided,
}: ApprovalCardProps) {
  const queryClient = useQueryClient();
  const nowMs = useMountedNowMs();
  const [busyDecision, setBusyDecision] = useState<
    "approve" | "reject" | "modify" | null
  >(null);
  const [localResolved, setLocalResolved] = useState<{
    status: "approved" | "rejected";
    at: string;
  } | null>(null);
  const [modifyOpen, setModifyOpen] = useState(false);
  const [modifyNote, setModifyNote] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const effectiveStatus =
    resolvedStatus ??
    localResolved?.status ??
    (proposal.status === "approved" || proposal.status === "rejected"
      ? proposal.status
      : null);
  const effectiveAt = resolvedAt ?? localResolved?.at ?? null;
  const risk = getApprovalRiskLevel(proposal.kind);
  const expiry = formatProposalExpiryHint(proposal.expiresAt, nowMs);
  const previewRows = formatPayloadPreview(proposal.payload);
  const isBusy = busyDecision !== null || externalBusy;

  async function submitDecision(decision: "approve" | "reject" | "modify") {
    if (isBusy || effectiveStatus) return;
    setBusyDecision(decision);
    setErrorText(null);
    try {
      const modifiedPayload =
        decision === "modify" && modifyNote.trim()
          ? { description: modifyNote.trim() }
          : undefined;
      const res = await fetch(
        `/api/jarvis/approvals/${encodeURIComponent(proposal.id)}/decide`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            channel,
            ...(modifiedPayload ? { modifiedPayload } : {}),
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        detail?: string;
        proposal?: { status?: string; resolvedAt?: string };
        mutatedDomains?: string[];
      } | null;

      if (!res.ok || json?.ok === false) {
        throw new Error(
          json?.error || json?.detail || "Could not resolve approval.",
        );
      }

      const nextStatus: "approved" | "rejected" =
        json?.proposal?.status === "rejected" || decision === "reject"
          ? "rejected"
          : "approved";
      const at = json?.proposal?.resolvedAt || new Date().toISOString();
      const mutated = Array.isArray(json?.mutatedDomains)
        ? json.mutatedDomains
        : ["proposals"];

      setLocalResolved({ status: nextStatus, at });
      setModifyOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });

      broadcastLocalApprovalDecision({
        type: "approval_decided",
        proposalId: proposal.id,
        status: nextStatus,
        decision,
        kind: proposal.kind,
        summary: proposal.summary,
        resolvedAt: at,
        channel,
        mutatedDomains: mutated,
      });

      onDecided?.({
        proposalId: proposal.id,
        status: nextStatus,
        mutatedDomains: mutated,
      });
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Failed to process approval.",
      );
    } finally {
      setBusyDecision(null);
    }
  }

  return (
    <div
      data-testid="universal-approval-card"
      className={cn(
        "space-y-2.5 rounded-xl border border-cd-line-strong bg-cd-surface-2",
        compact ? "p-3" : "p-4",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Badge className="border-cd-line-strong bg-cd-surface font-mono text-3xs text-cd-text uppercase">
            {effectiveStatus
              ? effectiveStatus === "approved"
                ? "✓ Approved"
                : "✕ Rejected"
              : `Approval · ${proposal.kind.replace(/_/g, " ")}`}
          </Badge>
          <Badge
            className={cn(
              "font-mono text-3xs uppercase",
              risk === "HIGH"
                ? "border-cd-bad/50 bg-cd-bad/10 text-cd-bad"
                : "border-cd-line bg-cd-surface text-cd-muted",
            )}
          >
            {risk} RISK
          </Badge>
        </div>

        {effectiveStatus && effectiveAt ? (
          <span className="font-mono text-3xs text-cd-faint tabular-nums">
            {new Date(effectiveAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        ) : expiry ? (
          <span className="inline-flex items-center gap-1 font-mono text-2xs text-cd-faint tabular-nums">
            <Clock className="size-3" aria-hidden="true" />
            {expiry}
          </span>
        ) : null}
      </div>

      <p className="text-compact font-medium text-cd-text">
        {proposal.summary}
      </p>

      {!compact && previewRows.length > 0 ? (
        <div className="grid grid-cols-1 gap-1 rounded-lg border border-cd-line bg-cd-bg px-2.5 py-2 sm:grid-cols-2">
          {previewRows.map(([k, v]) => (
            <div key={k} className="truncate font-mono text-3xs text-cd-muted">
              <span className="text-cd-faint">{k}: </span>
              <span className="text-cd-text">{v}</span>
            </div>
          ))}
        </div>
      ) : null}

      {modifyOpen && !effectiveStatus ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={modifyNote}
            onChange={(e) => setModifyNote(e.target.value)}
            placeholder="Override note or updated description..."
            className="h-8 flex-1 font-mono text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={isBusy}
            onClick={() => void submitDecision("modify")}
          >
            {busyDecision === "modify" ? "Saving..." : "Apply & Approve"}
          </Button>
        </div>
      ) : null}

      {errorText ? (
        <p className="font-mono text-2xs text-cd-bad">{errorText}</p>
      ) : null}

      {!effectiveStatus ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={isBusy}
            aria-label={`Approve proposal: ${proposal.summary}`}
            onClick={() => void submitDecision("approve")}
          >
            <Check className="size-3.5" aria-hidden="true" />
            {busyDecision === "approve" ? "Approving..." : "Approve"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            aria-label={`Reject proposal: ${proposal.summary}`}
            onClick={() => void submitDecision("reject")}
          >
            <X className="size-3.5" aria-hidden="true" />
            {busyDecision === "reject" ? "Rejecting..." : "Reject"}
          </Button>
          {allowModify ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isBusy}
              onClick={() => setModifyOpen((v) => !v)}
            >
              <Pencil className="size-3" aria-hidden="true" />
              Modify
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
