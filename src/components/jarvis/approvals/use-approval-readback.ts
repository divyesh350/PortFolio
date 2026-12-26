"use client";

import { useCallback, useState } from "react";

const LIST_PATH: Record<string, string> = {
  task: "tasks",
  subtask: "tasks",
  project: "projects",
  area: "areas",
  goal: "goals",
  habit: "habits?active_only=false",
  habit_log: "habits?active_only=false",
  finance_entry: "finance/entries?limit=50",
  finance_budget: "finance/budgets",
  recurring_commitment: "finance/commitments",
  reminder: "reminders?limit=50",
  schedule: "schedules",
};

export interface ReadbackResult {
  status: "idle" | "matched" | "differences" | "refresh-failed";
  record: Record<string, unknown> | null;
  diffs: Array<{ field: string; preview: unknown; saved: unknown }>;
}

function normalize(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(String).join(",");
  return String(value);
}

export function comparePreviewToRecord(
  preview: Record<string, unknown>,
  saved: Record<string, unknown>,
): Array<{ field: string; preview: unknown; saved: unknown }> {
  const keys = new Set([...Object.keys(preview), ...Object.keys(saved)]);
  const diffs: Array<{ field: string; preview: unknown; saved: unknown }> = [];
  for (const field of keys) {
    if (["id", "tenantId", "ownerId", "createdAt", "updatedAt"].includes(field))
      continue;
    if (!(field in preview)) continue;
    if (normalize(preview[field]) !== normalize(saved[field])) {
      diffs.push({ field, preview: preview[field], saved: saved[field] });
    }
  }
  return diffs;
}

export function useApprovalReadback() {
  const [result, setResult] = useState<ReadbackResult>({
    status: "idle",
    record: null,
    diffs: [],
  });

  const readBack = useCallback(
    async (
      entity: string,
      savedId: string,
      preview: Record<string, unknown>,
    ) => {
      const path = LIST_PATH[entity];
      if (!path) {
        setResult({ status: "matched", record: null, diffs: [] });
        return;
      }
      try {
        const res = await fetch(`/api/life-os/${path}`, { cache: "no-store" });
        if (!res.ok) throw new Error("refresh failed");
        const data = (await res.json()) as unknown;
        const rows = Array.isArray(data)
          ? data
          : data && typeof data === "object" && "flatGoals" in data
            ? ((data as { flatGoals?: unknown[] }).flatGoals ?? [])
            : [];
        const record =
          rows.find((row): row is Record<string, unknown> =>
            Boolean(
              row &&
              typeof row === "object" &&
              String((row as { id?: unknown }).id) === savedId,
            ),
          ) || null;
        if (!record) {
          setResult({ status: "refresh-failed", record: null, diffs: [] });
          return;
        }
        const diffs = comparePreviewToRecord(preview, record);
        setResult({
          status: diffs.length ? "differences" : "matched",
          record,
          diffs,
        });
      } catch {
        setResult({ status: "refresh-failed", record: null, diffs: [] });
      }
    },
    [],
  );

  return { result, readBack };
}
