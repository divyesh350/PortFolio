"use client";

import { DestinationPreview } from "@/components/jarvis/approvals/destination-preview";
import { decideProposalRequest } from "@/lib/proposal-decide";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface FieldDef {
  label?: string;
  type?: string;
  choices?: string[];
  required?: boolean;
  clearable?: boolean;
  advanced?: boolean;
}

interface ProposalDetail {
  id: string;
  revision: number;
  payloadHash: string;
  status: string;
  canApprove: boolean;
  kind?: string;
  entity?: string;
  operation?: string;
  after?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  fieldDefs?: Record<string, FieldDef>;
  fieldOrigins?: Record<string, string>;
  errors?: Array<{ field: string; message: string }>;
  summary?: string;
  impact?: Record<string, unknown>;
  history?: Array<{ after?: Record<string, unknown> }>;
  executionReceipt?: { result?: { id?: string } } | null;
}

const DESTINATION_HREF: Record<string, string> = {
  task: "/life-os",
  subtask: "/life-os",
  project: "/life-os",
  area: "/life-os",
  goal: "/life-os",
  habit: "/life-os",
  habit_log: "/life-os",
  finance_entry: "/life-os",
  finance_budget: "/life-os",
  recurring_commitment: "/life-os",
  reminder: "/life-os",
  schedule: "/life-os",
  gmail_send: "/mail",
  workspace_write: "/today",
  skill_create: "/skills",
  browser_apply_submit: "/browser",
};

export function ApprovalEditor({
  proposalId,
  payload,
  onResolved,
}: {
  proposalId: string;
  payload?: Record<string, unknown>;
  onResolved?: (status: string) => void;
}) {
  const [detail, setDetail] = useState<ProposalDetail | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [statusLine, setStatusLine] = useState("Loading draft");
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const pending = useRef<Record<string, unknown>>({});
  const pendingClear = useRef<string[]>([]);
  const timer = useRef<number | null>(null);
  const editSeq = useRef(0);
  const approveRef = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    const settingsRes = await fetch("/api/settings");
    if (settingsRes.ok) {
      const settings = (await settingsRes.json()) as {
        editableApprovalsEnabled?: boolean;
      };
      if (settings.editableApprovalsEnabled === false) {
        setEnabled(false);
        return;
      }
    }
    const res = await fetch(
      `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
    );
    if (!res.ok) {
      setStatusLine("Unable to refresh");
      return;
    }
    const next = (await res.json()) as ProposalDetail;
    setDetail(next);
    setDraft({ ...(next.after || {}) });
    setStatusLine(next.status === "pending" ? "Ready for review" : next.status);
    const savedId = next.executionReceipt?.result?.id;
    if (savedId) setReceiptId(savedId);
  }, [proposalId]);

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timerId);
  }, [load]);

  const fields = useMemo(() => {
    const defs = detail?.fieldDefs || {};
    return Object.entries(defs);
  }, [detail]);

  const flush = useCallback(async () => {
    if (
      !detail ||
      (Object.keys(pending.current).length === 0 &&
        pendingClear.current.length === 0)
    )
      return;
    const set = { ...pending.current };
    const clear = [...pendingClear.current];
    pending.current = {};
    pendingClear.current = [];
    setBusy(true);
    setStatusLine("Saving");
    try {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseRevision: detail.revision,
            editId: `edit-${detail.revision}-${++editSeq.current}`,
            set,
            clear,
          }),
        },
      );
      if (res.status === 409) {
        setStatusLine("Conflict · refresh to review both edits");
        await load();
        return;
      }
      if (!res.ok) {
        setStatusLine("Could not save this edit");
        return;
      }
      const next = (await res.json()) as ProposalDetail;
      setDetail(next);
      setDraft({ ...(next.after || {}) });
      setStatusLine("Saved");
    } catch {
      setStatusLine("Offline · edits kept in this session");
    } finally {
      setBusy(false);
    }
  }, [detail, load, proposalId]);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
      void flush();
    };
  }, [flush]);

  const queueEdit = (key: string, value: unknown) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    pending.current = { ...pending.current, [key]: value };
    pendingClear.current = pendingClear.current.filter((item) => item !== key);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void flush();
    }, 400);
  };

  const queueClear = (key: string) => {
    setDraft((prev) => ({ ...prev, [key]: null }));
    pendingClear.current = Array.from(new Set([...pendingClear.current, key]));
    const nextPending = { ...pending.current };
    delete nextPending[key];
    pending.current = nextPending;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void flush();
    }, 400);
  };

  const generateDescription = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}/suggest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseRevision: detail.revision,
            fields: ["description"],
            instruction: "Add a description",
          }),
        },
      );
      if (!res.ok) return;
      const body = (await res.json()) as {
        suggestions?: Record<string, unknown>;
      };
      const value = body.suggestions?.description;
      if (typeof value === "string") queueEdit("description", value);
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    const previous = detail?.history?.[detail.history.length - 1]?.after;
    if (!previous || !detail) return;
    pending.current = { ...previous };
    await flush();
  };

  if (!enabled) return null;
  if (!payload?.entity && !detail?.entity && !detail?.fieldDefs) return null;

  const destination =
    DESTINATION_HREF[String(detail?.entity || detail?.kind || "")] ||
    "/life-os";
  const readOnly = detail?.operation === "delete";

  if (receiptId || detail?.status === "approved") {
    return (
      <div className="mt-2 rounded-lg border border-cd-line px-3 py-2 text-xs">
        <p className="font-medium text-cd-text">
          Saved ·{" "}
          {String(draft.title || draft.name || detail?.summary || "Record")}
        </p>
        <p className="font-mono text-3xs text-cd-muted">
          {String(draft.priority || "")}
          {draft.dueDate ? ` · ${String(draft.dueDate)}` : ""}
        </p>
        <a className="underline" href={destination}>
          {detail?.entity === "task" ? "Open task" : "Open destination"}
        </a>
      </div>
    );
  }

  const canApprove =
    Boolean(detail?.canApprove) &&
    !busy &&
    statusLine !== "Offline · edits kept in this session";
  const advancedCount = fields.filter(([, spec]) => spec.advanced).length;
  const visibleFields = fields.filter(
    ([, spec]) => showAdvanced || !spec.advanced,
  );

  return (
    <form
      className="mt-2 space-y-2 rounded-lg border border-cd-line bg-cd-surface/80 p-3 max-sm:fixed max-sm:inset-0 max-sm:z-40 max-sm:overflow-auto max-sm:bg-cd-bg max-sm:p-4"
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
        {detail?.operation || "Review"} {detail?.entity || detail?.kind || ""} ·
        Draft {detail?.revision || 1}
      </p>
      {visibleFields.map(([key, spec]) => {
        const origin = detail?.fieldOrigins?.[key];
        const value = draft[key];
        const invalid = detail?.errors?.some((error) => error.field === key);
        return (
          <label key={key} className="block text-xs text-cd-text">
            <span className="mb-1 flex items-center gap-2 font-mono text-3xs text-cd-muted uppercase">
              {spec.label || key}
              {origin === "generated" ? <span>Generated</span> : null}
              {origin === "default" ? <span>Default</span> : null}
              {invalid ? <span>Invalid</span> : null}
            </span>
            {spec.type === "textarea" ? (
              <textarea
                className="min-h-16 w-full rounded-md border border-cd-line bg-cd-bg px-2 py-1 text-xs"
                value={value == null ? "" : String(value)}
                disabled={readOnly && key !== "reason"}
                onChange={(event) => queueEdit(key, event.target.value)}
                onBlur={() => void flush()}
              />
            ) : spec.type === "enum" ? (
              <select
                className="min-h-11 w-full rounded-md border border-cd-line bg-cd-bg px-2 text-xs"
                value={value == null ? "" : String(value)}
                disabled={readOnly}
                onChange={(event) => queueEdit(key, event.target.value)}
              >
                {(spec.choices || []).map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            ) : spec.type === "bool" ? (
              <input
                type="checkbox"
                checked={Boolean(value)}
                disabled={readOnly}
                onChange={(event) => queueEdit(key, event.target.checked)}
              />
            ) : (
              <input
                className="min-h-11 w-full rounded-md border border-cd-line bg-cd-bg px-2 text-xs"
                value={value == null ? "" : String(value)}
                disabled={readOnly && key !== "reason"}
                onChange={(event) => queueEdit(key, event.target.value)}
                onBlur={() => void flush()}
              />
            )}
            {spec.clearable && !readOnly ? (
              <button
                type="button"
                className="mt-1 font-mono text-3xs text-cd-muted underline"
                onClick={() => queueClear(key)}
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
      {detail?.entity === "task" && !readOnly ? (
        <button
          type="button"
          className="min-h-11 rounded-md border border-cd-line px-3 text-xs"
          onClick={() => void generateDescription()}
        >
          Generate description
        </button>
      ) : null}
      <DestinationPreview
        impact={detail?.impact}
        payload={{
          ...(payload || {}),
          kind: detail?.kind || payload?.kind,
          entity: detail?.entity || payload?.entity,
          operation: detail?.operation || payload?.operation,
          after: draft,
          before: detail?.before || payload?.before,
        }}
      />
      {detail?.errors?.length ? (
        <ul className="text-xs text-cd-bad">
          {detail.errors.map((error) => (
            <li key={`${error.field}-${error.message}`}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 bg-cd-surface/95 py-2">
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
          onClick={() => void undo()}
        >
          Undo
        </button>
        <button
          ref={approveRef}
          type="button"
          disabled={!canApprove}
          className="min-h-11 rounded-md bg-cd-btn-bg px-3 text-xs font-semibold text-cd-btn-ink disabled:opacity-50"
          onClick={() =>
            void flush().then(() =>
              decideProposalRequest(proposalId, "approve", {
                revision: detail?.revision,
                payloadHash: detail?.payloadHash,
              }).then(async (res) => {
                if (!res.ok) {
                  setStatusLine("Approval was not accepted. Refresh.");
                  return;
                }
                const body = (await res.json()) as {
                  status?: string;
                  execution?: { id?: string };
                };
                if (body.execution?.id) setReceiptId(body.execution.id);
                onResolved?.(body.status || "approved");
                await load();
              }),
            )
          }
        >
          Approve &{" "}
          {detail?.operation === "delete"
            ? detail.entity === "finance_entry"
              ? "void"
              : detail.entity === "area"
                ? "archive"
                : "remove"
            : detail?.operation === "create"
              ? `create ${detail.entity || "record"}`
              : "save"}
        </button>
        <span className="font-mono text-3xs text-cd-muted" aria-live="polite">
          {statusLine}
        </span>
      </div>
    </form>
  );
}
