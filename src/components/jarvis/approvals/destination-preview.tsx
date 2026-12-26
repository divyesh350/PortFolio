"use client";

import { Circle } from "lucide-react";

type Payload = Record<string, unknown>;

function afterOf(payload?: Payload): Record<string, unknown> {
  const after = payload?.after;
  return after && typeof after === "object"
    ? (after as Record<string, unknown>)
    : {};
}

function text(value: unknown, empty = "Empty"): string {
  if (value === null || value === undefined || value === "") return empty;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

const ENTITY_COPY: Record<string, { destination: string; empty: string }> = {
  task: { destination: "Preview in Tasks", empty: "No task created yet" },
  subtask: {
    destination: "Preview in parent task",
    empty: "No subtask saved yet",
  },
  project: {
    destination: "Preview in Projects",
    empty: "No project created yet",
  },
  area: { destination: "Preview in Areas", empty: "No area created yet" },
  goal: { destination: "Preview in Goals", empty: "No goal created yet" },
  habit: { destination: "Preview in Habits", empty: "No habit created yet" },
  habit_log: {
    destination: "Preview in habit history",
    empty: "No log saved yet",
  },
  finance_entry: {
    destination: "Preview in Ledger",
    empty: "No ledger write yet",
  },
  finance_budget: {
    destination: "Preview in Monthly budgets",
    empty: "No budget saved yet",
  },
  recurring_commitment: {
    destination: "Preview in Commitments",
    empty: "No commitment saved yet",
  },
  reminder: {
    destination: "Preview in Reminders",
    empty: "No reminder saved yet",
  },
  schedule: {
    destination: "Preview in Schedules",
    empty: "No schedule saved yet",
  },
};

export function DestinationPreview({
  payload,
  impact,
}: {
  payload?: Payload;
  impact?: Record<string, unknown>;
}) {
  if (!payload) return null;
  const entity = String(payload.entity || "");
  const operation = String(payload.operation || "");
  const after = afterOf(payload);
  const before =
    payload.before && typeof payload.before === "object"
      ? (payload.before as Record<string, unknown>)
      : null;
  const copy = ENTITY_COPY[entity];

  if (entity === "task") {
    return (
      <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
        <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Preview in Tasks
        </p>
        <div className="mt-2 flex items-start gap-3">
          <Circle className="mt-0.5 size-4 text-cd-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-cd-text">
              {String(after.title || "Untitled task")}
            </p>
            <p className="font-mono text-3xs text-cd-muted">
              {String(after.priority || "medium")}
              {after.dueDate ? ` · ${String(after.dueDate)}` : ""}
              {after.projectTag ? ` · ${String(after.projectTag)}` : ""}
            </p>
          </div>
        </div>
        <p className="mt-2 font-mono text-3xs text-cd-faint">
          {operation === "create"
            ? "No task created yet"
            : "No task changed yet"}
        </p>
      </div>
    );
  }

  if (entity === "finance_budget") {
    const oldLimit = before?.monthlyLimitPaise ?? before?.monthlyLimitRupees;
    const newLimit = after.monthlyLimitPaise ?? after.monthlyLimitRupees;
    return (
      <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
        <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Preview in Monthly budgets
        </p>
        <p className="mt-2 text-xs text-cd-text">
          {String(after.category || before?.category || "Category")} · old{" "}
          {text(oldLimit)} → new {text(newLimit)}
        </p>
        <p className="mt-1 font-mono text-3xs text-cd-muted">
          Spend stays on the ledger. Saving a limit writes zero transactions.
        </p>
      </div>
    );
  }

  if (entity === "finance_entry" && operation === "delete") {
    return (
      <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
        <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Preview in Ledger
        </p>
        <p className="mt-2 text-xs text-cd-text">
          Void entry and keep history
          {after.reason || after.voidReason
            ? ` · ${String(after.reason || after.voidReason)}`
            : ""}
        </p>
      </div>
    );
  }

  if (entity === "schedule") {
    const days = Array.isArray(after.weekdays)
      ? after.weekdays.map(String)
      : [];
    return (
      <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
        <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Preview in Schedules
        </p>
        <p className="mt-2 text-xs text-cd-text">
          {String(after.name || "Untitled schedule")} ·{" "}
          {String(after.startTime || "09:00")}
          {after.skillEffort ? ` · ${String(after.skillEffort)}` : ""}
        </p>
        <p className="mt-1 font-mono text-3xs text-cd-muted">
          Next runs: {days.slice(0, 3).join(", ") || "weekdays pending"}
        </p>
        <p className="mt-2 font-mono text-3xs text-cd-faint">
          Editing never starts a run.
        </p>
      </div>
    );
  }

  if (!entity) {
    const kind = String(payload.kind || "");
    if (!kind && !payload.to && !payload.range && !payload.path) return null;
    return (
      <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
        <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Connected service review
        </p>
        <p className="mt-2 text-xs text-cd-text">
          {payload.to
            ? `Email to ${String(payload.to)} · ${String(payload.subject || "")}`
            : payload.range
              ? `Sheet range ${String(payload.range)}`
              : payload.path
                ? `Vault path ${String(payload.path)}`
                : payload.employer
                  ? `${String(payload.employer)} · ${String(payload.role || "role")}`
                  : payload.name
                    ? `Skill ${String(payload.name)}`
                    : "Review this connected action before it runs."}
        </p>
        <p className="mt-2 font-mono text-3xs text-cd-faint">
          Nothing is sent, written, or submitted until you approve.
        </p>
      </div>
    );
  }

  const rows = Object.entries(after).filter(
    ([key, value]) => value !== undefined && key !== "id",
  );
  return (
    <div className="mt-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
      <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
        {copy?.destination || `Preview · ${entity.replaceAll("_", " ")}`}
      </p>
      {operation === "delete" ? (
        <p className="mt-2 text-xs text-cd-text">
          {entity === "finance_entry"
            ? "Void entry and keep history"
            : entity === "area"
              ? "Archive this area"
              : "Remove this record"}
          {before?.title || before?.name
            ? `: ${String(before.title || before.name)}`
            : ""}
        </p>
      ) : (
        <dl className="mt-2 space-y-1 text-xs">
          {rows.slice(0, 10).map(([key, value]) => (
            <div key={key} className="flex justify-between gap-3">
              <dt className="text-cd-muted">{key}</dt>
              <dd className="truncate text-cd-text">
                {entity === "goal" && key === "current"
                  ? text(value ?? 0, "0")
                  : text(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {operation === "update" && before ? (
        <p className="mt-2 font-mono text-3xs text-cd-faint">
          Current → proposed. Cleared values stay empty after approval.
        </p>
      ) : (
        <p className="mt-2 font-mono text-3xs text-cd-faint">
          {copy?.empty || "Nothing is saved until you approve."}
        </p>
      )}
      {impact?.summary ? (
        <p className="mt-2 text-xs text-cd-muted">{String(impact.summary)}</p>
      ) : null}
      {impact?.linkedTaskCount != null ? (
        <p className="mt-1 font-mono text-3xs text-cd-muted">
          Linked tasks: {String(impact.linkedTaskCount)}
        </p>
      ) : null}
    </div>
  );
}
