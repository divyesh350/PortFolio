"use client";

import { ApprovalReceipt } from "@/components/jarvis/approvals/approval-receipt";
import { DestinationPreview } from "@/components/jarvis/approvals/destination-preview";
import { FieldRenderer } from "@/components/jarvis/approvals/field-renderer";
import { useApprovalDecision } from "@/components/jarvis/approvals/use-approval-decision";
import { useApprovalReadback } from "@/components/jarvis/approvals/use-approval-readback";
import { useDraftSync } from "@/components/jarvis/approvals/use-draft-sync";
import { decideProposalRequest } from "@/lib/proposal-decide";
import { mayApplySuggestion } from "@/lib/review-keys";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

const DESTINATION_HREF: Record<string, string> = {
  task: "/life-os?tab=tasks",
  subtask: "/life-os?tab=tasks",
  project: "/life-os?tab=projects",
  area: "/life-os?tab=areas",
  goal: "/life-os?tab=goals",
  habit: "/life-os?tab=habits",
  habit_log: "/life-os?tab=habits",
  finance_entry: "/life-os?tab=finance",
  finance_budget: "/life-os?tab=finance",
  recurring_commitment: "/life-os?tab=finance",
  reminder: "/life-os?tab=reminders",
  schedule: "/life-os?tab=schedules",
  gmail_send: "/mail",
  workspace_write: "/today",
  skill_create: "/skills",
  browser_apply_submit: "/browser",
};

function destinationHref(base: string, id: string | null): string {
  if (!id) return base;
  return `${base}${base.includes("?") ? "&" : "?"}id=${encodeURIComponent(id)}`;
}

export function ApprovalEditor({
  proposalId,
  payload,
  onResolved,
}: {
  proposalId: string;
  payload?: Record<string, unknown>;
  onResolved?: (status: string) => void;
}) {
  const sync = useDraftSync(proposalId);
  const decision = useApprovalDecision(proposalId);
  const readback = useApprovalReadback();
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [mobileSheet, setMobileSheet] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [suggestionSource, setSuggestionSource] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const approveRef = useRef<HTMLButtonElement | null>(null);
  const suggestSeq = useRef(0);
  const suggestAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    const focusApprove = (event: Event) => {
      const targetId = (event as CustomEvent<{ proposalId?: string }>).detail
        ?.proposalId;
      if (targetId && targetId !== proposalId) return;
      approveRef.current?.focus();
    };
    window.addEventListener("jarvis:focus-approve", focusApprove);
    return () =>
      window.removeEventListener("jarvis:focus-approve", focusApprove);
  }, [proposalId]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const syncSheet = () => setMobileSheet(media.matches);
    syncSheet();
    media.addEventListener("change", syncSheet);
    return () => media.removeEventListener("change", syncSheet);
  }, []);

  const fields = useMemo(() => {
    const defs = sync.detail?.fieldDefs || {};
    return Object.entries(defs);
  }, [sync.detail]);

  const generateDescription = async () => {
    if (!sync.detail) return;
    suggestAbort.current?.abort();
    const controller = new AbortController();
    suggestAbort.current = controller;
    const seq = ++suggestSeq.current;
    const requestStamp = sync.getStamp();
    setGenerating(true);
    try {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}/suggest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            baseRevision: requestStamp.revision,
            fields: ["description"],
            instruction: "Add a description",
          }),
        },
      );
      if (!res.ok || seq !== suggestSeq.current) return;
      const body = (await res.json()) as {
        suggestions?: Record<string, unknown>;
        source?: string;
        sources?: Record<string, string>;
      };
      const value = body.suggestions?.description;
      if (typeof value !== "string") return;
      const latest = sync.getStamp();
      if (!mayApplySuggestion(requestStamp, latest, latest.dirty)) {
        sync.setStatusLine("Manual edit kept · suggestion discarded");
        return;
      }
      const sourceLabel =
        body.sources?.description || body.source || "template";
      const current = sync.draft.description;
      if (typeof current === "string" && current.trim()) {
        setSuggestion(value);
        setSuggestionSource(sourceLabel);
        return;
      }
      sync.queueEdit("description", value);
      sync.setStatusLine(
        sourceLabel === "template"
          ? "Template suggestion added · edit before approving"
          : "Generated suggestion added · edit before approving",
      );
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
      sync.setStatusLine("Suggestion failed · edit manually");
    } finally {
      if (seq === suggestSeq.current) setGenerating(false);
    }
  };

  useEffect(() => () => suggestAbort.current?.abort(), []);

  const approveVisible = async () => {
    if (
      sync.phase !== "clean" ||
      sync.hasLocalEdits ||
      !sync.online ||
      generating ||
      decision.uncertain
    )
      return;
    const current = sync.detail;
    if (!current?.canApprove) return;
    if (!decision.tryBeginDecision(current.revision)) return;
    try {
      let res: Response;
      try {
        res = await decision.submitOrReconcile({
          revision: current.revision,
          payloadHash: current.payloadHash,
        });
      } catch {
        sync.setStatusLine("Outcome uncertain · check status before retrying");
        return;
      }
      if (!res.ok) {
        await sync.load();
        sync.setStatusLine("Approval was not accepted. Refresh.");
        return;
      }
      const body = (await res.json()) as {
        status?: string;
        success?: boolean;
        execution?: { id?: string; ok?: boolean };
      };
      if (body.success === false || body.execution?.ok === false) {
        sync.setStatusLine("Saved outcome was not verified. Refresh.");
        return;
      }
      const savedId = body.execution?.id;
      if (savedId) setReceiptId(savedId);
      onResolved?.(body.status || "approved");
      await sync.load();
      if (savedId) {
        await readback.readBack(
          String(current.entity || sync.detail?.entity || ""),
          savedId,
          current.after || sync.draft,
        );
      }
    } finally {
      decision.endDecision();
    }
  };

  if (!sync.enabled) return null;

  const savedId =
    receiptId || sync.detail?.executionReceipt?.result?.id || null;
  const destination = destinationHref(
    sync.detail?.destinationRoute ||
      DESTINATION_HREF[
        String(sync.detail?.entity || sync.detail?.kind || "")
      ] ||
      "/life-os",
    savedId,
  );
  const readOnly = sync.detail?.operation === "delete";

  if (minimized) {
    return (
      <button
        type="button"
        className="mt-2 min-h-11 font-mono text-3xs text-cd-muted underline"
        onClick={() => setMinimized(false)}
      >
        Resume review
      </button>
    );
  }

  if (savedId || sync.detail?.status === "approved") {
    return (
      <ApprovalReceipt
        title={String(
          sync.draft.title ||
            sync.draft.name ||
            sync.detail?.summary ||
            "Record",
        )}
        destination={destination}
        entity={sync.detail?.entity}
        readback={readback.result}
        onRetryRefresh={() => {
          if (!savedId) return;
          void readback.readBack(
            String(sync.detail?.entity || ""),
            savedId,
            sync.draft,
          );
        }}
      />
    );
  }

  const dirty =
    sync.phase === "dirty" ||
    sync.phase === "saving" ||
    sync.phase === "conflict" ||
    sync.phase === "offline" ||
    sync.hasLocalEdits;
  const canApprove =
    Boolean(sync.detail?.canApprove) &&
    sync.phase === "clean" &&
    sync.online &&
    !dirty &&
    !generating &&
    !decision.uncertain &&
    !(sync.detail?.errors && sync.detail.errors.length > 0);
  const advancedCount = fields.filter(([, spec]) => spec.advanced).length;
  const visibleFields = fields.filter(
    ([, spec]) => showAdvanced || !spec.advanced,
  );

  const editor = (
    <form
      className="mt-2 space-y-2 rounded-lg border border-cd-line bg-cd-surface/80 p-3 max-sm:fixed max-sm:inset-0 max-sm:z-50 max-sm:mt-0 max-sm:flex max-sm:h-dvh max-sm:w-screen max-sm:flex-col max-sm:overflow-auto max-sm:rounded-none max-sm:border-0 max-sm:bg-cd-bg max-sm:p-4"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          (event.target as HTMLElement).tagName !== "TEXTAREA"
        )
          event.preventDefault();
      }}
    >
      <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
        {sync.detail?.operation || "Review"}{" "}
        {sync.detail?.entity || sync.detail?.kind || ""} · Draft{" "}
        {sync.detail?.revision || 1}
      </p>
      <p className="text-xs text-cd-text">
        Editing {String(sync.draft.title || sync.draft.name || "draft")}
      </p>
      <div className="flex flex-wrap gap-2">
        {(sync.detail?.effects || ["Local only"]).map((badge) => (
          <span
            key={badge}
            className="rounded-full border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted"
          >
            {badge}
          </span>
        ))}
      </div>
      <button
        type="button"
        className="min-h-11 font-mono text-3xs text-cd-muted underline"
        onClick={() => setMinimized(true)}
      >
        Exit edit mode
      </button>
      {visibleFields.map(([key, spec]) => {
        const origin = sync.detail?.fieldOrigins?.[key];
        const value = sync.draft[key];
        const invalid = sync.detail?.errors?.some(
          (error) => error.field === key,
        );
        return (
          <label key={key} className="block text-xs text-cd-text">
            <span className="mb-1 flex items-center gap-2 font-mono text-3xs text-cd-muted uppercase">
              {spec.label || key}
              {origin === "generated" ? <span>Generated</span> : null}
              {origin === "template" ? <span>Template</span> : null}
              {origin === "default" ? <span>Default</span> : null}
              {invalid ? <span>Invalid</span> : null}
            </span>
            <div onBlur={() => void sync.flush()}>
              <FieldRenderer
                fieldKey={key}
                spec={spec}
                value={value}
                readOnly={readOnly && key !== "reason"}
                onChange={(next) => {
                  sync.queueEdit(key, next);
                }}
              />
            </div>
            {spec.clearable && !readOnly ? (
              <button
                type="button"
                className="mt-1 font-mono text-3xs text-cd-muted underline"
                onClick={() => sync.queueClear(key)}
              >
                Clear {spec.label || key}
              </button>
            ) : null}
          </label>
        );
      })}
      {advancedCount > 0 ? (
        <button
          type="button"
          className="min-h-11 rounded-md border border-cd-line px-3 text-xs"
          onClick={() => setShowAdvanced((prev) => !prev)}
        >
          More details ({advancedCount})
        </button>
      ) : null}
      {sync.detail?.entity === "task" && !readOnly ? (
        <button
          type="button"
          className="min-h-11 rounded-md border border-cd-line px-3 text-xs"
          onClick={() => void generateDescription()}
        >
          Generate description
        </button>
      ) : null}
      {suggestion ? (
        <div className="rounded-md border border-cd-line p-2 text-xs">
          <p className="text-cd-muted">
            {suggestionSource === "template"
              ? "Suggested description (template fallback)"
              : suggestionSource === "literal"
                ? "Description (owner text)"
                : "Suggested description (generated)"}
          </p>
          <p>{suggestion}</p>
          {compareOpen ? (
            <p className="mt-2 text-cd-muted">
              Yours: {String(sync.draft.description || "")}
            </p>
          ) : null}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="min-h-11 underline"
              onClick={() => setCompareOpen((prev) => !prev)}
            >
              Compare
            </button>
            <button
              type="button"
              className="min-h-11 underline"
              onClick={() => {
                sync.queueEdit("description", suggestion);
                setSuggestion(null);
                setCompareOpen(false);
              }}
            >
              Replace
            </button>
            <button
              type="button"
              className="min-h-11 underline"
              onClick={() => setSuggestion(null)}
            >
              Keep mine
            </button>
          </div>
        </div>
      ) : null}
      {sync.conflict ? (
        <div className="rounded-md border border-cd-line p-2 text-xs">
          <p>Review changes</p>
          <p>
            Your edit stays in this session. Current draft is on the server.
          </p>
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() =>
              sync.setStatusLine("Your edit stays local. Review both values.")
            }
          >
            Review current draft
          </button>
          <button
            type="button"
            className="ml-2 min-h-11 underline"
            onClick={() => void sync.flush()}
          >
            Retry
          </button>
        </div>
      ) : null}
      <DestinationPreview
        impact={sync.detail?.impact}
        payload={{
          ...(payload || {}),
          kind: sync.detail?.kind || payload?.kind,
          entity: sync.detail?.entity || payload?.entity,
          operation: sync.detail?.operation || payload?.operation,
          after: sync.draft,
          before: sync.detail?.before || payload?.before,
        }}
      />
      {sync.detail?.errors?.length ? (
        <ul className="text-xs text-cd-bad">
          {sync.detail.errors.map((error) => (
            <li key={`${error.field}-${error.message}`}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-2 bg-cd-bg py-2">
        <button
          type="button"
          className="min-h-11 rounded-md border border-cd-line px-3 text-xs"
          onClick={() =>
            void decideProposalRequest(proposalId, "reject").then((res) => {
              if (res.ok) onResolved?.("rejected");
            })
          }
        >
          Discard
        </button>
        <button
          type="button"
          className="min-h-11 rounded-md border border-cd-line px-3 text-xs"
          onClick={() => void sync.undo()}
        >
          Undo
        </button>
        <button
          ref={approveRef}
          type="button"
          disabled={!canApprove}
          className="min-h-11 rounded-md bg-cd-btn-bg px-3 text-xs font-semibold text-cd-btn-ink disabled:opacity-50"
          onClick={() => void approveVisible()}
        >
          Approve &{" "}
          {sync.detail?.operation === "delete"
            ? sync.detail.entity === "finance_entry"
              ? "void"
              : sync.detail.entity === "area"
                ? "archive"
                : "remove"
            : sync.detail?.operation === "create"
              ? `create ${sync.detail.entity || "record"}`
              : "save"}
        </button>
        <span className="font-mono text-3xs text-cd-muted" aria-live="polite">
          {sync.statusLine}
        </span>
        {decision.uncertain ? (
          <button
            type="button"
            className="min-h-11 rounded-md border border-cd-line px-3 text-xs underline"
            onClick={() =>
              void decision.reconcileStatus().then((statusBody) => {
                if (!statusBody) {
                  sync.setStatusLine("Still unable to check status. Retry.");
                  return;
                }
                const saved = statusBody.executionReceipt?.result?.id;
                if (saved && statusBody.status === "approved") {
                  setReceiptId(saved);
                  void readback.readBack(
                    String(sync.detail?.entity || ""),
                    saved,
                    sync.detail?.after || sync.draft,
                  );
                }
                void sync.load();
              })
            }
          >
            Check status
          </button>
        ) : null}
      </div>
    </form>
  );

  if (mobileSheet && typeof document !== "undefined")
    return createPortal(
      <div className="admin-command-deck text-cd-text">{editor}</div>,
      document.body,
    );
  return editor;
}
