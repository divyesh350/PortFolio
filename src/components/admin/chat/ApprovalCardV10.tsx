"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { broadcastLocalApprovalDecision } from "@/hooks/use-approval-sync";
import { useMountedNowMs } from "@/hooks/use-mounted-now-ms";
import { formatProposalExpiryHint } from "@/lib/ist-format";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import { cn } from "@/lib/cn";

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

interface ApprovalCardV10Props {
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
  className?: string;
}

export function ApprovalCardV10({
  proposal,
  channel = "web",
  compact = false,
  allowModify = true,
  externalBusy = false,
  resolvedStatus = null,
  resolvedAt = null,
  onDecided,
  className,
}: ApprovalCardV10Props) {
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

  const cardStyle = {
    border: "1px solid var(--chat-line)",
    borderRadius: "12px",
    padding: compact ? "12px 14px" : "16px",
    background: "var(--chat-pan)",
    marginTop: "10px",
  } as React.CSSProperties;

  const badgeStyle = {
    border: "1px solid var(--chat-line)",
    borderRadius: "99px",
    padding: "3px 10px",
    font: "10.5px ui-monospace, Menlo, monospace",
    letterSpacing: "0.05em",
    textTransform: "uppercase",
    whiteSpace: "nowrap" as const,
    color: risk === "HIGH" ? "var(--chat-fg)" : "var(--chat-mut)",
    background: risk === "HIGH" ? "rgba(248, 113, 113, 0.15)" : "transparent",
    borderColor: risk === "HIGH" ? "var(--chat-fg)" : "var(--chat-line)",
  } as React.CSSProperties;

  return (
    <div
      data-testid="approval-card-v10"
      className={cn("space-y-2.5", className)}
      style={cardStyle}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span
            style={{
              font: "10.5px ui-monospace, Menlo, monospace",
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--chat-mut)",
            }}
          >
            {effectiveStatus
              ? effectiveStatus === "approved"
                ? "✓ Approved"
                : "✕ Rejected"
              : `Approval · ${proposal.kind.replace(/_/g, " ")}`}
          </span>
          <span style={badgeStyle}>{risk} RISK</span>
        </div>

        {effectiveStatus && effectiveAt ? (
          <span
            style={{
              font: "10.5px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {new Date(effectiveAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        ) : expiry ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              font: "10.5px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span
              style={{
                width: "7px",
                height: "7px",
                borderRadius: "50%",
                background: "var(--chat-fg)",
                animation: "pl 1s infinite",
                marginRight: "6px",
              }}
            />
            {expiry}
          </span>
        ) : null}
      </div>

      <p
        style={{
          margin: "4px 0 2px",
          fontWeight: 600,
          color: "var(--chat-fg)",
        }}
      >
        {proposal.summary}
      </p>

      {!compact && previewRows.length > 0 ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "4px 16px",
            fontSize: "12px",
            color: "var(--chat-mut)",
          }}
        >
          {previewRows.map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <span style={{ color: "var(--chat-mut)" }}>{k}: </span>
              <span style={{ color: "var(--chat-fg)" }}>{v}</span>
            </div>
          ))}
        </div>
      ) : null}

      {modifyOpen && !effectiveStatus ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "8px",
            alignItems: "center",
          }}
        >
          <input
            type="text"
            value={modifyNote}
            onChange={(e) => setModifyNote(e.target.value)}
            placeholder="Override note or updated description..."
            style={{
              flex: 1,
              border: "1px solid var(--chat-line)",
              borderRadius: "8px",
              padding: "7px 10px",
              font: "12px ui-monospace, Menlo, monospace",
              background: "var(--chat-pan)",
              color: "var(--chat-fg)",
              minWidth: "200px",
            }}
          />
          <button
            type="button"
            onClick={() => void submitDecision("modify")}
            disabled={isBusy}
            style={{
              background: "var(--chat-fg)",
              color: "var(--chat-bg)",
              border: "1px solid var(--chat-fg)",
              borderRadius: "8px",
              padding: "6px 11px",
              font: "inherit",
              cursor: isBusy ? "not-allowed" : "pointer",
              opacity: isBusy ? 0.5 : 1,
            }}
          >
            {busyDecision === "modify" ? "Saving..." : "Apply & Approve"}
          </button>
        </div>
      ) : null}

      {errorText ? (
        <p
          style={{
            font: "10.5px ui-monospace, Menlo, monospace",
            color: "var(--chat-fg)",
          }}
        >
          {errorText}
        </p>
      ) : null}

      {!effectiveStatus ? (
        <div
          className={cn("opts")}
          style={{
            display: "flex",
            gap: "8px",
            flexWrap: "wrap",
            marginTop: "10px",
          }}
        >
          <button
            type="button"
            onClick={() => void submitDecision("approve")}
            disabled={isBusy}
            style={{
              background: "var(--chat-fg)",
              color: "var(--chat-bg)",
              border: "1px solid var(--chat-fg)",
              borderRadius: "8px",
              padding: "6px 11px",
              font: "inherit",
              cursor: isBusy ? "not-allowed" : "pointer",
              opacity: isBusy ? 0.5 : 1,
            }}
            aria-label={`Approve proposal: ${proposal.summary}`}
          >
            {busyDecision === "approve" ? "Approving..." : "Approve"}
          </button>
          <button
            type="button"
            onClick={() => void submitDecision("reject")}
            disabled={isBusy}
            style={{
              background: "transparent",
              color: "inherit",
              border: "1px solid var(--chat-line)",
              borderRadius: "8px",
              padding: "6px 11px",
              font: "inherit",
              cursor: isBusy ? "not-allowed" : "pointer",
              opacity: isBusy ? 0.5 : 1,
            }}
            aria-label={`Reject proposal: ${proposal.summary}`}
          >
            {busyDecision === "reject" ? "Rejecting..." : "Skip"}
          </button>
          {allowModify ? (
            <button
              type="button"
              onClick={() => setModifyOpen((v) => !v)}
              disabled={isBusy}
              style={{
                background: "transparent",
                color: "inherit",
                border: "1px solid var(--chat-line)",
                borderRadius: "8px",
                padding: "6px 11px",
                font: "inherit",
                cursor: isBusy ? "not-allowed" : "pointer",
                opacity: isBusy ? 0.5 : 1,
              }}
            >
              Modify
            </button>
          ) : null}
          <span
            style={{
              alignSelf: "center",
              font: "10.5px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
            }}
          >
            Syncs to Voice · Telegram · Browser
          </span>
        </div>
      ) : null}
    </div>
  );
}
