/**
 * @file LeftRail.tsx
 * @description Left rail for Neural Core Today: live clocks & agenda, expandable
 *              Pulse bars (tasks, habits, conditional debt & hottest quota), and
 *              live IST routines with pause/resume and run-now controls.
 *
 * @responsibilities
 * - Render primary + secondary timezone clocks and calendar agenda countdowns.
 * - Render expandable Tasks and Habits pulse bars backed by `POST /api/jarvis/actions/quick`.
 * - Conditionally render Debt bar (`money.loanConfigured`) and Quota bar (usage API).
 * - Render live Routines with IST `fired` / `next` / `queued` status, pause, and run-now.
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { memo, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronRight, Pause, Play } from "lucide-react";
import type { RoutineCard } from "@/components/admin/command-center/types";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

export interface AgendaItem {
  id?: string;
  title?: string;
  start?: string;
}

export interface HottestQuota {
  model: string;
  pct: number;
}

interface LeftRailProps {
  zones: string[];
  agenda: AgendaItem[];
  pulse?: StateSummaryPayload;
  hottestQuota: HottestQuota | null;
  routines: RoutineCard[];
  onMutatedDomains: (domains: string[]) => void;
  onRunSkill: (slug: string, effort?: string) => void;
}

const CITY_LABELS: Record<string, string> = {
  "Asia/Kolkata": "IST · Bengaluru",
  UTC: "UTC",
  "America/Los_Angeles": "PT · San Francisco",
  "America/New_York": "ET · New York",
  "Europe/London": "UK · London",
};

function zoneLabel(zone: string): string {
  return CITY_LABELS[zone] ?? zone.split("/").pop()?.replace(/_/g, " ") ?? zone;
}

function countdownLabel(start?: string): string {
  if (!start) return "";
  const mins = Math.round((new Date(start).getTime() - Date.now()) / 60000);
  if (mins < 0) return "now";
  if (mins < 60) return `in ${mins}m`;
  return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function parseHHMM(hhmm: string): number | null {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function getIstMinutesNow(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hh * 60 + mm;
}

const ClockBlock = memo(function ClockBlock({ zones }: { zones: string[] }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const primary = zones[0] ?? "Asia/Kolkata";
  const secondary = zones.slice(1, 3);

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-2xl font-medium tracking-tight text-ink tabular-nums">
          {now.toLocaleTimeString("en-IN", {
            timeZone: primary,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false,
          })}
        </span>
        <span className="font-mono text-3xs tracking-wider text-ink-soft uppercase">
          {zoneLabel(primary)}
        </span>
      </div>
      {secondary.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 border-t border-line pt-1.5 font-mono text-3xs text-ink-soft tabular-nums">
          {secondary.map((z) => (
            <span key={z}>
              {zoneLabel(z)}{" "}
              <span className="text-ink">
                {now.toLocaleTimeString("en-IN", {
                  timeZone: z,
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
});

async function runQuickAction(body: Record<string, unknown>): Promise<boolean> {
  const res = await fetch("/api/jarvis/actions/quick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.ok;
}

export function LeftRail({
  zones,
  agenda,
  pulse,
  hottestQuota,
  routines: initialRoutines,
  onMutatedDomains,
  onRunSkill,
}: LeftRailProps) {
  const [expandedBar, setExpandedBar] = useState<"tasks" | "habits" | null>(
    null,
  );
  const [optimisticTasks, setOptimisticTasks] = useState<
    Record<string, boolean>
  >({});
  const [optimisticHabits, setOptimisticHabits] = useState<
    Record<string, boolean>
  >({});
  const [routinePausedOverrides, setRoutinePausedOverrides] = useState<
    Record<string, boolean>
  >({});
  const [routineError, setRoutineError] = useState("");

  const routines = useMemo(
    () =>
      initialRoutines.map((r) =>
        r.id in routinePausedOverrides
          ? { ...r, isPaused: Boolean(routinePausedOverrides[r.id]) }
          : r,
      ),
    [initialRoutines, routinePausedOverrides],
  );

  const openTasks = pulse?.tasks?.open ?? [];
  const completedCount = pulse?.tasks?.completedCount ?? 0;
  const openCount = pulse?.tasks?.openCount ?? openTasks.length;
  const totalTasks = openCount + completedCount;
  const localDeltaTasks = Object.values(optimisticTasks).filter(Boolean).length;
  const effectiveCompletedTasks = Math.min(
    totalTasks,
    completedCount + localDeltaTasks,
  );
  const taskPct =
    totalTasks > 0
      ? Math.round((effectiveCompletedTasks / totalTasks) * 100)
      : 0;

  const habitItems = useMemo(
    () => pulse?.habits?.items ?? [],
    [pulse?.habits?.items],
  );
  const habitTotal = pulse?.habits?.total ?? habitItems.length;
  const habitDoneBase = pulse?.habits?.doneToday ?? 0;
  const habitDone = useMemo(() => {
    if (habitItems.length === 0) return habitDoneBase;
    return habitItems.filter((h) =>
      h.name in optimisticHabits ? optimisticHabits[h.name] : h.completedToday,
    ).length;
  }, [habitItems, habitDoneBase, optimisticHabits]);
  const habitPct =
    habitTotal > 0 ? Math.round((habitDone / habitTotal) * 100) : 0;

  const loanConfigured = Boolean(pulse?.money?.loanConfigured);
  const loanPct = Math.max(
    0,
    Math.min(100, Math.round(pulse?.money?.loanPercentPaid ?? 0)),
  );

  async function toggleTask(taskId: string, checked: boolean) {
    setOptimisticTasks((prev) => ({ ...prev, [taskId]: checked }));
    const ok = await runQuickAction({
      kind: checked ? "task_complete" : "task_not_done",
      taskId,
    });
    if (!ok) {
      setOptimisticTasks((prev) => ({ ...prev, [taskId]: !checked }));
      return;
    }
    onMutatedDomains(["tasks"]);
  }

  async function toggleHabit(habitName: string, checked: boolean) {
    setOptimisticHabits((prev) => ({ ...prev, [habitName]: checked }));
    const ok = await runQuickAction({
      kind: checked ? "habit_mark" : "habit_unmark",
      habitName,
    });
    if (!ok) {
      setOptimisticHabits((prev) => ({ ...prev, [habitName]: !checked }));
      return;
    }
    onMutatedDomains(["habits"]);
  }

  async function toggleRoutinePause(r: RoutineCard) {
    const next = !r.isPaused;
    setRoutineError("");
    setRoutinePausedOverrides((prev) => ({ ...prev, [r.id]: next }));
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
      setRoutinePausedOverrides((prev) => ({ ...prev, [r.id]: !next }));
      setRoutineError("Could not update routine.");
    }
  }

  const nowIstMins = getIstMinutesNow();
  const nextRoutineId = useMemo(() => {
    let bestId: string | null = null;
    let bestMins = Infinity;
    for (const r of routines) {
      if (r.isPaused) continue;
      const m = parseHHMM(r.startTime);
      if (m !== null && m >= nowIstMins && m < bestMins) {
        bestMins = m;
        bestId = r.id;
      }
    }
    return bestId;
  }, [routines, nowIstMins]);

  return (
    <motion.aside
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.22, ease: "easeOut" }}
      aria-label="Clocks, pulse, and routines"
      className="hidden min-h-0 w-72 shrink-0 flex-col gap-3 overflow-y-auto border-r border-line bg-surface/60 p-3 min-[821px]:flex"
    >
      {/* Clocks & Agenda */}
      <section className="rounded-sm border border-line bg-bg/70 p-2.5">
        <header className="mb-1.5 flex items-center justify-between">
          <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
            Clocks &amp; Agenda
          </h2>
          <span className="font-mono text-3xs text-faint">
            {pulse?.dateLabel ?? ""}
          </span>
        </header>
        <ClockBlock zones={zones} />
        <div className="mt-2.5 border-t border-line pt-2">
          {agenda.length === 0 ? (
            <Link
              href="/admin/settings"
              className="inline-block rounded-sm border border-line px-2 py-1 font-mono text-3xs text-ink-soft hover:text-ink"
            >
              Connect Google Calendar
            </Link>
          ) : (
            <ul className="space-y-1.5">
              {agenda.slice(0, 3).map((ev, idx) => (
                <li
                  key={ev.id ?? idx}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate text-ink">{ev.title}</span>
                  <span className="shrink-0 rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs text-ink-soft tabular-nums">
                    {countdownLabel(ev.start)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Today Pulse */}
      <section className="rounded-sm border border-line bg-bg/70 p-2.5">
        <header className="mb-2 flex items-center justify-between">
          <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
            Today Pulse
          </h2>
          {pulse?.setup?.remainingCount ? (
            <Link
              href="/admin/onboarding"
              className="font-mono text-3xs text-ink-soft hover:text-ink"
            >
              {pulse.setup.remainingCount} setup →
            </Link>
          ) : null}
        </header>

        <div className="space-y-2.5">
          {/* Tasks bar (expandable) */}
          <div>
            <button
              type="button"
              aria-expanded={expandedBar === "tasks"}
              onClick={() =>
                setExpandedBar((cur) => (cur === "tasks" ? null : "tasks"))
              }
              className="flex w-full items-center justify-between text-left font-mono text-xs text-ink"
            >
              <span className="flex items-center gap-1">
                {expandedBar === "tasks" ? (
                  <ChevronDown className="size-3 text-ink-soft" />
                ) : (
                  <ChevronRight className="size-3 text-ink-soft" />
                )}
                Tasks
              </span>
              <span className="text-ink-soft tabular-nums">
                {effectiveCompletedTasks}/{totalTasks}
              </span>
            </button>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-sm bg-line">
              <motion.div
                className="h-full bg-ink"
                initial={false}
                animate={{ width: `${taskPct}%` }}
                transition={{ duration: 0.28, ease: "easeOut" }}
              />
            </div>
            <AnimatePresence initial={false}>
              {expandedBar === "tasks" ? (
                <motion.ul
                  key="tasks-list"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="mt-2 space-y-1 overflow-hidden border-t border-line pt-1.5"
                >
                  {openTasks.length === 0 ? (
                    <li className="font-mono text-3xs text-ink-soft">
                      No open tasks.
                    </li>
                  ) : (
                    openTasks.slice(0, 6).map((t) => {
                      const checked = Boolean(optimisticTasks[t.id]);
                      return (
                        <li
                          key={t.id}
                          className="flex items-center gap-2 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              void toggleTask(t.id, e.target.checked)
                            }
                            className="size-3.5 accent-current"
                          />
                          <span
                            className={`truncate ${checked ? "text-faint line-through" : "text-ink"}`}
                          >
                            {t.title}
                          </span>
                        </li>
                      );
                    })
                  )}
                </motion.ul>
              ) : null}
            </AnimatePresence>
          </div>

          {/* Habits bar (expandable) */}
          <div>
            <button
              type="button"
              aria-expanded={expandedBar === "habits"}
              onClick={() =>
                setExpandedBar((cur) => (cur === "habits" ? null : "habits"))
              }
              className="flex w-full items-center justify-between text-left font-mono text-xs text-ink"
            >
              <span className="flex items-center gap-1">
                {expandedBar === "habits" ? (
                  <ChevronDown className="size-3 text-ink-soft" />
                ) : (
                  <ChevronRight className="size-3 text-ink-soft" />
                )}
                Habits
              </span>
              <span className="text-ink-soft tabular-nums">
                {habitDone}/{habitTotal}
              </span>
            </button>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-sm bg-line">
              <motion.div
                className="h-full bg-ink"
                initial={false}
                animate={{ width: `${habitPct}%` }}
                transition={{ duration: 0.28, ease: "easeOut" }}
              />
            </div>
            <AnimatePresence initial={false}>
              {expandedBar === "habits" ? (
                <motion.ul
                  key="habits-list"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="mt-2 space-y-1 overflow-hidden border-t border-line pt-1.5"
                >
                  {habitItems.length === 0 ? (
                    <li className="font-mono text-3xs text-ink-soft">
                      No habits configured.
                    </li>
                  ) : (
                    habitItems.map((h) => {
                      const checked =
                        h.name in optimisticHabits
                          ? Boolean(optimisticHabits[h.name])
                          : h.completedToday;
                      return (
                        <li
                          key={h.name}
                          className="flex items-center gap-2 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              void toggleHabit(h.name, e.target.checked)
                            }
                            className="size-3.5 accent-current"
                          />
                          <span
                            className={`truncate ${checked ? "text-faint line-through" : "text-ink"}`}
                          >
                            {h.name}
                          </span>
                        </li>
                      );
                    })
                  )}
                </motion.ul>
              ) : null}
            </AnimatePresence>
          </div>

          {/* Debt bar (only when loanConfigured) */}
          {loanConfigured ? (
            <div>
              <div className="flex items-center justify-between font-mono text-xs text-ink">
                <Link href="/admin/finance" className="hover:underline">
                  Debt Paid
                </Link>
                <span className="text-ink-soft tabular-nums">{loanPct}%</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-sm bg-line">
                <motion.div
                  className="h-full bg-ink"
                  initial={false}
                  animate={{ width: `${loanPct}%` }}
                  transition={{ duration: 0.28, ease: "easeOut" }}
                />
              </div>
            </div>
          ) : null}

          {/* Hottest Quota bar (only when usage overview succeeds) */}
          {hottestQuota ? (
            <div>
              <div className="flex items-center justify-between font-mono text-xs text-ink">
                <Link
                  href="/admin/usage"
                  className="truncate hover:underline"
                  title={hottestQuota.model}
                >
                  Quota · {hottestQuota.model.split("/").pop()}
                </Link>
                <span className="shrink-0 text-ink-soft tabular-nums">
                  {Math.round(hottestQuota.pct)}%
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-sm bg-line">
                <motion.div
                  className="h-full bg-ink"
                  initial={false}
                  animate={{
                    width: `${Math.min(100, Math.max(0, Math.round(hottestQuota.pct)))}%`,
                  }}
                  transition={{ duration: 0.28, ease: "easeOut" }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* Routines */}
      <section className="rounded-sm border border-line bg-bg/70 p-2.5">
        <header className="mb-2 flex items-center justify-between">
          <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
            Routines
          </h2>
          <Link
            href="/admin/schedules"
            className="font-mono text-3xs text-ink-soft hover:text-ink"
          >
            All →
          </Link>
        </header>
        {routines.length === 0 ? (
          <p className="font-mono text-3xs text-ink-soft">
            No active routines.
          </p>
        ) : (
          <ul className="space-y-2">
            {routines.map((r) => {
              const startMins = parseHHMM(r.startTime);
              const statusLabel = r.isPaused
                ? "paused"
                : r.id === nextRoutineId
                  ? "next"
                  : startMins !== null && startMins < nowIstMins
                    ? "fired"
                    : "queued";

              return (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-2 border-b border-line pb-1.5 last:border-b-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-ink">
                      {r.name}
                    </p>
                    <p className="font-mono text-3xs text-ink-soft tabular-nums">
                      {r.startTime} IST · {statusLabel}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={
                        r.isPaused ? "Resume routine" : "Pause routine"
                      }
                      onClick={() => void toggleRoutinePause(r)}
                      className="rounded-sm border border-line p-1 text-ink-soft hover:text-ink"
                    >
                      {r.isPaused ? (
                        <Play className="size-3" />
                      ) : (
                        <Pause className="size-3" />
                      )}
                    </button>
                    {r.skillSlug ? (
                      <button
                        type="button"
                        aria-label={`Run ${r.name}`}
                        onClick={() =>
                          onRunSkill(r.skillSlug!, r.skillEffort ?? "medium")
                        }
                        className="rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs text-ink-soft uppercase hover:text-ink"
                      >
                        Run
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {routineError ? (
          <p className="mt-1.5 font-mono text-3xs text-ink-soft">
            {routineError}
          </p>
        ) : null}
      </section>
    </motion.aside>
  );
}
