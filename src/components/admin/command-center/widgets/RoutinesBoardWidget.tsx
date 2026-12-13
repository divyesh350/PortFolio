"use client";

import { useState } from "react";
import { Timer } from "lucide-react";
import type { RoutineCard } from "../types";
import { WidgetShell } from "./MicroAppsWidget";

function inLabel(mins?: number) {
  if (mins === undefined) return "";
  return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function RoutinesBoardWidget({
  routines: initial,
}: {
  routines: RoutineCard[];
}) {
  const [routines, setRoutines] = useState(initial);
  const [note, setNote] = useState("");

  async function togglePause(r: RoutineCard) {
    const next = !r.isPaused;
    setRoutines((rows) =>
      rows.map((x) => (x.id === r.id ? { ...x, isPaused: next } : x)),
    );
    const body =
      r.source === "system"
        ? { jobKey: r.id, isPaused: next }
        : { windowId: r.id, isPaused: next };
    const res = await fetch("/api/admin/schedules", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setRoutines((rows) =>
        rows.map((x) => (x.id === r.id ? { ...x, isPaused: !next } : x)),
      );
      setNote("Could not update routine.");
    }
  }

  async function runNow(r: RoutineCard) {
    if (!r.skillSlug) return;
    setNote(`Running /${r.skillSlug}…`);
    const res = await fetch(`/api/jarvis/skills/${r.skillSlug}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ effortLevel: r.skillEffort ?? "medium" }),
    });
    setNote(res.ok ? `Started /${r.skillSlug}.` : "Run failed.");
  }

  return (
    <WidgetShell title="Routines Board" icon={Timer}>
      <ul className="space-y-2">
        {routines.map((r) => (
          <li
            key={r.id}
            className="flex items-center justify-between gap-2 border-b border-line pb-2 text-sm"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-ink">{r.name}</p>
              <p className="truncate font-mono text-xs text-ink-soft tabular-nums">
                {r.startTime} IST
                {r.nextInMinutes !== undefined && !r.isPaused
                  ? ` · Next: ${inLabel(r.nextInMinutes)}`
                  : ""}
                {r.skillSlug ? ` · /${r.skillSlug}` : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs uppercase">
                {r.engine ?? "APScheduler"}
              </span>
              <button
                type="button"
                className="rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs uppercase hover:text-ink"
                onClick={() => void togglePause(r)}
              >
                {r.isPaused ? "Resume" : "Pause"}
              </button>
              {r.skillSlug ? (
                <button
                  type="button"
                  className="rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs uppercase hover:text-ink"
                  onClick={() => void runNow(r)}
                >
                  ▶ Run
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {note ? (
        <p className="mt-2 font-mono text-3xs text-ink-soft">{note}</p>
      ) : null}
    </WidgetShell>
  );
}
