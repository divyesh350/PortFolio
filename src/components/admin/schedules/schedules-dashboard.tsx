/**
 * @file schedules-dashboard.tsx
 * @description Scheduled Jobs Control Center (/admin/schedules) UI built on JARVIS's
 *              dark obsidian & gold Command Deck design tokens. Displays top telemetry counters,
 *              system automation jobs, AI/User schedule windows & reminders with rationale,
 *              instant Pause/Resume switches, Run Now triggers, Edit dialogs, and CronRunLog feed.
 *
 * @responsibilities
 * - Display Active, Paused, and Sends Messages telemetry cards.
 * - Manage pause states, Run Now triggers, creation, editing, and deletion cleanly.
 * - Use native `<dialog>` elements (`showModal()`) for accessible schedule editing modals.
 *
 * @dependencies
 * - react: useRef, useState
 * - src/components/admin/page-header.tsx: PageHeader
 *
 * @usedBy
 * - src/app/admin/(dashboard)/schedules/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useRef, useState } from "react";
import { PageHeader } from "@/components/admin/page-header";
import { useAssistantName } from "@/context/assistant-name-context";

export interface SerializedSystemJob {
  jobKey: string;
  title: string;
  rationale: string;
  scheduleLabel: string;
  endpointBadge: string;
  engine: string;
  pausable: boolean;
  pauseSettingKey: string | null;
  isPaused: boolean;
  sendsMessages: boolean;
  deliveryChannels: string[];
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}

export interface SerializedScheduleWindow {
  id: string;
  name: string;
  kind: string;
  weekdays: string[];
  startTime: string;
  endTime: string | null;
  voiceBriefing: boolean;
  isActive: boolean;
  isPaused: boolean;
  rationale: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}

export interface SerializedReminder {
  id: string;
  title: string | null;
  message: string;
  dueAt: string;
  recurrence: string;
  isCompleted: boolean;
  isPaused: boolean;
  rationale: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}

export interface SerializedCronLog {
  id: string;
  jobKey: string;
  jobKind: string;
  engine: string;
  status: string;
  summary: string | null;
  latencyMs: number | null;
  ranAt: string;
}

export interface SerializedExecutionEngines {
  qstashDailyPulseCount: number;
  qstashDailyLimit: number;
  inngest: {
    monthKey: string;
    redisKey: string;
    usedSteps: number;
    limit: number;
    failoverThreshold: number;
    percentUsed: number;
    overFailoverLimit: boolean;
    configured: boolean;
  };
}

export interface SchedulesHubClientData {
  telemetry: {
    activeCount: number;
    pausedCount: number;
    sendsMessagesCount: number;
  };
  executionEngines: SerializedExecutionEngines;
  systemJobs: SerializedSystemJob[];
  scheduleWindows: SerializedScheduleWindow[];
  reminders: SerializedReminder[];
  recentLogs: SerializedCronLog[];
}

const WEEKDAY_OPTIONS = [
  { key: "mon", label: "Mon" },
  { key: "tue", label: "Tue" },
  { key: "wed", label: "Wed" },
  { key: "thu", label: "Thu" },
  { key: "fri", label: "Fri" },
  { key: "sat", label: "Sat" },
  { key: "sun", label: "Sun" },
];

function engineBadgeMeta(engine?: string | null): {
  label: string;
  classes: string;
} {
  if (engine === "inngest") {
    return {
      label: "Inngest",
      classes: "border-line-strong bg-ink/10 text-ink",
    };
  }
  if (engine === "manual") {
    return {
      label: "Manual",
      classes: "border-line bg-bg text-ink-soft",
    };
  }
  return {
    label: "QStash",
    classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
  };
}

function statusBadgeClasses(status: string | null): string {
  if (status === "ok") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (status === "skipped") {
    return "border-line-strong bg-cd-surface-2 text-ink";
  }
  if (status === "error") {
    return "border-red/50 bg-red/15 text-red";
  }
  return "border-line bg-bg text-mute";
}

export function SchedulesDashboard({
  initialData,
}: {
  initialData: SchedulesHubClientData;
}) {
  const { assistantName } = useAssistantName();
  const [data, setData] = useState<SchedulesHubClientData>(initialData);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const windowDialogRef = useRef<HTMLDialogElement | null>(null);
  const reminderDialogRef = useRef<HTMLDialogElement | null>(null);

  const [editingWindowId, setEditingWindowId] = useState<string | null>(null);
  const [winName, setWinName] = useState("");
  const [winWeekdays, setWinWeekdays] = useState<string[]>([
    "mon",
    "wed",
    "fri",
  ]);
  const [winStart, setWinStart] = useState("19:30");
  const [winEnd, setWinEnd] = useState("");
  const [winVoice, setWinVoice] = useState(false);
  const [winRationale, setWinRationale] = useState("");

  const [editingReminderId, setEditingReminderId] = useState<string | null>(
    null,
  );
  const [remTitle, setRemTitle] = useState("");
  const [remMessage, setRemMessage] = useState("");
  const [remDueAt, setRemDueAt] = useState("");
  const [remRecurrence, setRemRecurrence] = useState<
    "once" | "daily" | "weekly"
  >("once");
  const [remRationale, setRemRationale] = useState("");

  function openNewWindowModal() {
    setEditingWindowId(null);
    setWinName("");
    setWinWeekdays(["mon", "tue", "wed", "thu", "fri"]);
    setWinStart("08:00");
    setWinEnd("");
    setWinVoice(false);
    setWinRationale("");
    windowDialogRef.current?.showModal();
  }

  function openEditWindowModal(w: SerializedScheduleWindow) {
    setEditingWindowId(w.id);
    setWinName(w.name);
    setWinWeekdays(w.weekdays.length > 0 ? w.weekdays : ["mon"]);
    setWinStart(w.startTime);
    setWinEnd(w.endTime ?? "");
    setWinVoice(w.voiceBriefing);
    setWinRationale(w.rationale ?? "");
    windowDialogRef.current?.showModal();
  }

  function openNewReminderModal() {
    setEditingReminderId(null);
    setRemTitle("");
    setRemMessage("");
    const tomorrow = new Date(Date.now() + 3600_000).toISOString().slice(0, 16);
    setRemDueAt(tomorrow);
    setRemRecurrence("once");
    setRemRationale("");
    reminderDialogRef.current?.showModal();
  }

  function openEditReminderModal(r: SerializedReminder) {
    setEditingReminderId(r.id);
    setRemTitle(r.title ?? "");
    setRemMessage(r.message);
    setRemDueAt(new Date(r.dueAt).toISOString().slice(0, 16));
    setRemRecurrence(
      r.recurrence === "daily" || r.recurrence === "weekly"
        ? r.recurrence
        : "once",
    );
    setRemRationale(r.rationale ?? "");
    reminderDialogRef.current?.showModal();
  }

  async function runApi(
    key: string,
    method: "PATCH" | "POST" | "DELETE",
    payload: Record<string, unknown>,
    successMsg?: string,
  ) {
    setBusyKey(key);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/schedules", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Operation failed.");
      }
      setData({
        telemetry: json.telemetry,
        executionEngines: json.executionEngines,
        systemJobs: json.systemJobs,
        scheduleWindows: json.scheduleWindows,
        reminders: json.reminders,
        recentLogs: json.recentLogs,
      });
      if (successMsg) {
        setBanner({ type: "ok", text: successMsg });
      }
      return true;
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Schedule action failed.",
      });
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveWindow(e: React.FormEvent) {
    e.preventDefault();
    if (editingWindowId) {
      const ok = await runApi(
        `win-save-${editingWindowId}`,
        "PATCH",
        {
          targetType: "schedule_window",
          id: editingWindowId,
          name: winName,
          weekdays: winWeekdays,
          startTime: winStart,
          endTime: winEnd.trim() ? winEnd.trim() : null,
          voiceBriefing: winVoice,
          rationale: winRationale.trim() || null,
        },
        `Updated schedule window "${winName}".`,
      );
      if (ok) windowDialogRef.current?.close();
    } else {
      const ok = await runApi(
        "win-create",
        "POST",
        {
          action: "create_window",
          name: winName,
          kind: "custom",
          weekdays: winWeekdays,
          startTime: winStart,
          ...(winEnd.trim() ? { endTime: winEnd.trim() } : {}),
          voiceBriefing: winVoice,
          rationale: winRationale.trim() || "Scheduled routine via Admin Hub",
        },
        `Created schedule window "${winName}".`,
      );
      if (ok) windowDialogRef.current?.close();
    }
  }

  async function handleSaveReminder(e: React.FormEvent) {
    e.preventDefault();
    if (editingReminderId) {
      const ok = await runApi(
        `rem-save-${editingReminderId}`,
        "PATCH",
        {
          targetType: "reminder",
          id: editingReminderId,
          title: remTitle.trim() || undefined,
          message: remMessage,
          dueAt: new Date(remDueAt).toISOString(),
          recurrence: remRecurrence,
          rationale: remRationale.trim() || null,
        },
        `Updated reminder.`,
      );
      if (ok) reminderDialogRef.current?.close();
    } else {
      const ok = await runApi(
        "rem-create",
        "POST",
        {
          action: "create_reminder",
          ...(remTitle.trim() ? { title: remTitle.trim() } : {}),
          message: remMessage,
          triggerAt: new Date(remDueAt).toISOString(),
          recurrence: remRecurrence,
          rationale:
            remRationale.trim() || "User-scheduled alert via Admin Hub",
        },
        `Created reminder.`,
      );
      if (ok) reminderDialogRef.current?.close();
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS // AUTONOMOUS ORCHESTRATOR"
        title="Scheduled Jobs Hub"
        description={`Unified Command Deck view of QStash system automations, recurring ${assistantName} routines, and scheduled reminders — with pause switches, delivery badges, plain-English rationale, and execution history.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={openNewWindowModal}
              className="rounded-lg border border-line-strong bg-ink/10 px-3 py-2 font-mono text-xs font-semibold text-ink transition hover:bg-white/10"
            >
              + New Routine
            </button>
            <button
              type="button"
              onClick={openNewReminderModal}
              className="rounded-lg border border-line bg-cd-surface px-3 py-2 font-mono text-xs font-semibold text-ink transition hover:border-ink/40"
            >
              + New Reminder
            </button>
          </div>
        }
      />

      {banner && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs sm:text-sm ${
            banner.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Top Telemetry Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-emerald-500/30 bg-cd-surface/70 p-4">
          <p className="font-mono text-3xs tracking-widest text-emerald-300 uppercase">
            Active
          </p>
          <p className="mt-1 font-display text-3xl font-black text-ink">
            {data.telemetry.activeCount}
          </p>
          <p className="mt-0.5 text-xs text-mute">
            Enabled schedules & system loops
          </p>
        </div>

        <div className="rounded-xl border border-line-strong bg-cd-surface/70 p-4">
          <p className="font-mono text-3xs tracking-widest text-ink uppercase">
            Paused
          </p>
          <p className="mt-1 font-display text-3xl font-black text-ink">
            {data.telemetry.pausedCount}
          </p>
          <p className="mt-0.5 text-xs text-mute">
            Skipped safely without altering QStash
          </p>
        </div>

        <div className="rounded-xl border border-cyan-500/30 bg-cd-surface/70 p-4">
          <p className="font-mono text-3xs tracking-widest text-cyan-300 uppercase">
            Sends Messages
          </p>
          <p className="mt-1 font-display text-3xl font-black text-ink">
            {data.telemetry.sendsMessagesCount}
          </p>
          <p className="mt-0.5 text-xs text-mute">
            Dispatches Telegram, Voice, or Web alerts
          </p>
        </div>
      </div>

      {/* Execution Engines Meter */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-cyan-500/25 bg-cd-surface/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-mono text-3xs tracking-widest text-cyan-300 uppercase">
                Engine 1 · Upstash QStash (*/15 Pulse)
              </p>
              <p className="mt-1 font-display text-xl font-bold text-ink">
                {data.executionEngines.qstashDailyPulseCount} /{" "}
                {data.executionEngines.qstashDailyLimit.toLocaleString()} pulses
                today
              </p>
            </div>
            <span className="rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 font-mono text-3xs text-cyan-300 uppercase">
              QStash Active
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-bg">
            <div
              className="h-full rounded-full bg-cyan-400 transition-all"
              style={{
                width: `${Math.min(
                  100,
                  (data.executionEngines.qstashDailyPulseCount /
                    Math.max(1, data.executionEngines.qstashDailyLimit)) *
                    100,
                )}%`,
              }}
            />
          </div>
          <p className="mt-2 text-xs text-mute">
            Single heartbeat (~96 msgs/day IST) dispatching windows, reminders,
            and triggering Inngest schedules.
          </p>
        </div>

        <div
          className={`rounded-xl border p-4 ${
            data.executionEngines.inngest.overFailoverLimit
              ? "border-line-strong bg-cd-surface-2"
              : "border-line-strong bg-cd-surface/60"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-mono text-3xs tracking-widest text-ink uppercase">
                Engine 2 · Inngest Durable Pipelines (
                {data.executionEngines.inngest.monthKey} IST)
              </p>
              <p className="mt-1 font-display text-xl font-bold text-ink">
                {data.executionEngines.inngest.usedSteps.toLocaleString()} /{" "}
                {data.executionEngines.inngest.limit.toLocaleString()} steps (
                {data.executionEngines.inngest.percentUsed.toFixed(1)}%)
              </p>
            </div>
            {data.executionEngines.inngest.overFailoverLimit ? (
              <span className="rounded-full border border-line-strong bg-cd-surface-2 px-2.5 py-0.5 font-mono text-3xs text-ink uppercase">
                85% Quota Failover Active
              </span>
            ) : (
              <span className="rounded-full border border-line-strong bg-ink/10 px-2.5 py-0.5 font-mono text-3xs text-ink uppercase">
                {data.executionEngines.inngest.configured
                  ? "Inngest Armed"
                  : "Inline Fallback"}
              </span>
            )}
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-bg">
            <div
              className={`h-full rounded-full transition-all ${
                data.executionEngines.inngest.overFailoverLimit
                  ? "bg-ink"
                  : "bg-cd-btn-bg"
              }`}
              style={{
                width: `${Math.min(100, data.executionEngines.inngest.percentUsed)}%`,
              }}
            />
          </div>
          <p className="mt-2 text-xs text-mute">
            Step-memoized pipelines auto-fail over to bounded inline execution
            at{" "}
            {data.executionEngines.inngest.failoverThreshold.toLocaleString()}{" "}
            steps (85%).
          </p>
        </div>
      </div>

      {/* Section 1: System Automation Jobs */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
          System Automation Jobs
        </h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data.systemJobs.map((job) => (
            <article
              key={job.jobKey}
              className="flex flex-col justify-between gap-4 rounded-xl border border-line bg-cd-surface/60 p-4"
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
                        {job.title}
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${
                          job.isPaused
                            ? "border-line-strong bg-cd-surface-2 text-ink"
                            : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        {job.isPaused ? "Paused" : "Active"}
                      </span>
                      <span
                        className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${engineBadgeMeta(job.engine).classes}`}
                      >
                        {engineBadgeMeta(job.engine).label}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-2xs text-ink">
                      {job.scheduleLabel}
                    </p>
                  </div>

                  {job.pausable && job.pauseSettingKey && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!job.isPaused}
                      aria-label={`Toggle ${job.title}`}
                      disabled={busyKey === job.jobKey}
                      onClick={() =>
                        runApi(
                          job.jobKey,
                          "PATCH",
                          {
                            targetType: "system",
                            pauseSettingKey: job.pauseSettingKey,
                            isPaused: !job.isPaused,
                          },
                          `${job.title} is now ${!job.isPaused ? "paused" : "active"}.`,
                        )
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                        job.isPaused
                          ? "border-line bg-bg"
                          : "border-emerald-500/50 bg-emerald-500/25"
                      }`}
                    >
                      <span
                        className={`inline-block size-4 rounded-full transition-transform ${
                          job.isPaused
                            ? "translate-x-1 bg-mute"
                            : "translate-x-6 bg-emerald-300"
                        }`}
                      />
                    </button>
                  )}
                </div>

                <p className="rounded-lg border border-line/70 bg-bg/70 px-3 py-2 text-xs text-ink-soft">
                  {job.rationale}
                </p>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-sm border border-line bg-bg px-2 py-0.5 font-mono text-3xs text-mute">
                    {job.endpointBadge}
                  </span>
                  {job.deliveryChannels.map((ch) => (
                    <span
                      key={ch}
                      className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300"
                    >
                      {ch}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-center gap-2 text-2xs">
                  <span
                    className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${statusBadgeClasses(job.lastRunStatus)}`}
                  >
                    {job.lastRunStatus ?? "never"}
                  </span>
                  <span className="font-mono text-mute">
                    {job.lastRunAt
                      ? new Date(job.lastRunAt).toLocaleString()
                      : "No recorded runs yet"}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busyKey === `run:${job.jobKey}`}
                  onClick={() =>
                    runApi(
                      `run:${job.jobKey}`,
                      "POST",
                      { action: "run_now", jobKey: job.jobKey },
                      `Triggered ${job.title}.`,
                    )
                  }
                  className="rounded-sm border border-line-strong bg-ink/10 px-3 py-1 font-mono text-2xs font-semibold text-ink transition hover:bg-white/10 disabled:opacity-50"
                >
                  {busyKey === `run:${job.jobKey}` ? "Running..." : "Run Now"}
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Section 2: AI & User Scheduled Jobs */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
          AI & User Scheduled Jobs (
          {data.scheduleWindows.length + data.reminders.length})
        </h2>
        <div className="space-y-3">
          {data.scheduleWindows.length === 0 && data.reminders.length === 0 ? (
            <div className="rounded-xl border border-line bg-cd-surface/40 p-6 text-center text-xs text-mute">
              No recurring routines or pending reminders yet. Ask{" "}
              {assistantName} in Command Center or click &ldquo;+ New
              Routine&rdquo;.
            </div>
          ) : (
            <>
              {data.scheduleWindows.map((w) => (
                <article
                  key={w.id}
                  className="space-y-3 rounded-xl border border-line bg-cd-surface/60 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
                          {w.name}
                        </h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${
                            w.isPaused || !w.isActive
                              ? "border-line-strong bg-cd-surface-2 text-ink"
                              : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {w.isPaused || !w.isActive ? "Paused" : "Active"}
                        </span>
                        <span className="rounded-sm border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-mono text-3xs text-cyan-300 uppercase">
                          QStash
                        </span>
                        <span className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300">
                          Telegram
                        </span>
                        {w.voiceBriefing && (
                          <span className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300">
                            Voice
                          </span>
                        )}
                        <span className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300">
                          Web Alert
                        </span>
                      </div>
                      <p className="font-mono text-2xs text-ink">
                        {w.weekdays.map((d) => d.toUpperCase()).join("/")} at{" "}
                        {w.startTime}
                        {w.endTime ? `–${w.endTime}` : ""} IST ·{" "}
                        <span className="text-mute">window:{w.id}</span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!w.isPaused}
                        aria-label={`Pause or resume ${w.name}`}
                        disabled={busyKey === `toggle-w:${w.id}`}
                        onClick={() =>
                          runApi(
                            `toggle-w:${w.id}`,
                            "PATCH",
                            {
                              targetType: "schedule_window",
                              id: w.id,
                              isPaused: !w.isPaused,
                            },
                            `${w.name} is now ${!w.isPaused ? "paused" : "active"}.`,
                          )
                        }
                        className="rounded-sm border border-line bg-bg px-2.5 py-1 font-mono text-2xs text-ink transition hover:border-ink/40"
                      >
                        {w.isPaused ? "Resume" : "Pause"}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `run-w:${w.id}`}
                        onClick={() =>
                          runApi(
                            `run-w:${w.id}`,
                            "POST",
                            { action: "run_now", jobKey: `window:${w.id}` },
                            `Executed "${w.name}".`,
                          )
                        }
                        className="rounded-sm border border-line-strong bg-ink/10 px-2.5 py-1 font-mono text-2xs text-ink transition hover:bg-white/10"
                      >
                        {busyKey === `run-w:${w.id}` ? "Running..." : "Run Now"}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditWindowModal(w)}
                        className="rounded-sm border border-line bg-bg px-2.5 py-1 font-mono text-2xs text-mute hover:text-ink"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `del-w:${w.id}`}
                        onClick={() =>
                          runApi(
                            `del-w:${w.id}`,
                            "DELETE",
                            { targetType: "schedule_window", id: w.id },
                            `Deleted "${w.name}".`,
                          )
                        }
                        className="rounded-sm border border-red/30 bg-red/10 px-2.5 py-1 font-mono text-2xs text-red hover:bg-red/20"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <p className="rounded-lg border border-line/70 bg-bg/70 px-3 py-2 text-xs text-ink-soft">
                    <span className="mr-2 font-mono text-3xs tracking-wider text-ink uppercase">
                      Rationale:
                    </span>
                    {w.rationale ||
                      `Automated ${w.kind} routine briefing configured in IST.`}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-2xs text-mute">
                    <span
                      className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${statusBadgeClasses(w.lastRunStatus)}`}
                    >
                      {w.lastRunStatus ?? "pending"}
                    </span>
                    <span className="font-mono">
                      {w.lastRunAt
                        ? `Last run: ${new Date(w.lastRunAt).toLocaleString()}`
                        : "Awaiting first scheduled window"}
                    </span>
                    {w.lastSummary && (
                      <span className="text-ink-soft">· {w.lastSummary}</span>
                    )}
                  </div>
                </article>
              ))}

              {data.reminders.map((r) => (
                <article
                  key={r.id}
                  className="space-y-3 rounded-xl border border-line bg-cd-surface/60 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
                          {r.title || r.message.slice(0, 60)}
                        </h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${
                            r.isPaused
                              ? "border-line-strong bg-cd-surface-2 text-ink"
                              : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {r.isPaused ? "Paused" : "Active"}
                        </span>
                        <span className="rounded-sm border border-line bg-bg px-2 py-0.5 font-mono text-3xs text-ink uppercase">
                          {r.recurrence}
                        </span>
                        <span className="rounded-sm border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-mono text-3xs text-cyan-300 uppercase">
                          QStash
                        </span>
                        <span className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300">
                          Telegram
                        </span>
                        <span className="rounded-sm border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-3xs text-cyan-300">
                          Web Alert
                        </span>
                      </div>
                      <p className="font-mono text-2xs text-ink">
                        Due {new Date(r.dueAt).toLocaleString()} ·{" "}
                        <span className="text-mute">reminder:{r.id}</span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!r.isPaused}
                        aria-label={`Pause or resume reminder ${r.title ?? r.id}`}
                        disabled={busyKey === `toggle-r:${r.id}`}
                        onClick={() =>
                          runApi(
                            `toggle-r:${r.id}`,
                            "PATCH",
                            {
                              targetType: "reminder",
                              id: r.id,
                              isPaused: !r.isPaused,
                            },
                            `Reminder ${!r.isPaused ? "paused" : "resumed"}.`,
                          )
                        }
                        className="rounded-sm border border-line bg-bg px-2.5 py-1 font-mono text-2xs text-ink hover:border-ink/40"
                      >
                        {r.isPaused ? "Resume" : "Pause"}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `run-r:${r.id}`}
                        onClick={() =>
                          runApi(
                            `run-r:${r.id}`,
                            "POST",
                            { action: "run_now", jobKey: `reminder:${r.id}` },
                            `Dispatched reminder now.`,
                          )
                        }
                        className="rounded-sm border border-line-strong bg-ink/10 px-2.5 py-1 font-mono text-2xs text-ink hover:bg-white/10"
                      >
                        {busyKey === `run-r:${r.id}` ? "Running..." : "Run Now"}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditReminderModal(r)}
                        className="rounded-sm border border-line bg-bg px-2.5 py-1 font-mono text-2xs text-mute hover:text-ink"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `del-r:${r.id}`}
                        onClick={() =>
                          runApi(
                            `del-r:${r.id}`,
                            "DELETE",
                            { targetType: "reminder", id: r.id },
                            `Deleted reminder.`,
                          )
                        }
                        className="rounded-sm border border-red/30 bg-red/10 px-2.5 py-1 font-mono text-2xs text-red hover:bg-red/20"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <p className="rounded-lg border border-line/70 bg-bg/70 px-3 py-2 text-xs text-ink-soft">
                    <span className="mr-2 font-mono text-3xs tracking-wider text-ink uppercase">
                      Rationale:
                    </span>
                    {r.rationale || r.message}
                  </p>
                </article>
              ))}
            </>
          )}
        </div>
      </section>

      {/* Section 3: Recent Cron Run Logs */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
          Recent Execution Telemetry ({data.recentLogs.length})
        </h2>
        <div className="overflow-x-auto rounded-xl border border-line bg-cd-surface/60">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
              <tr>
                <th scope="col" className="px-3 py-2.5">
                  Timestamp
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Job Key
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Engine
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Status
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Latency
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Summary
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.recentLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-5 text-center text-mute">
                    No CronRunLog rows recorded yet.
                  </td>
                </tr>
              ) : (
                data.recentLogs.map((log) => {
                  const eng = engineBadgeMeta(log.engine);
                  return (
                    <tr key={log.id} className="hover:bg-bg/40">
                      <td className="px-3 py-2 font-mono text-2xs whitespace-nowrap text-mute">
                        {new Date(log.ranAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-mono text-2xs text-ink">
                        {log.jobKey}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${eng.classes}`}
                        >
                          {eng.label}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${statusBadgeClasses(log.status)}`}
                        >
                          {log.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-mute">
                        {log.latencyMs != null ? `${log.latencyMs} ms` : "—"}
                      </td>
                      <td className="px-3 py-2 text-ink-soft">
                        {log.summary || "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Native <dialog> for Create / Edit Schedule Window */}
      <dialog
        ref={windowDialogRef}
        className="m-auto w-full max-w-lg overscroll-contain rounded-xl border border-line bg-cd-surface p-6 text-ink backdrop:bg-black/75"
      >
        <form onSubmit={handleSaveWindow} className="space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="font-display text-lg font-bold text-ink uppercase">
              {editingWindowId ? "Edit Routine Window" : "New Routine Window"}
            </h3>
            <button
              type="button"
              onClick={() => windowDialogRef.current?.close()}
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-mute hover:text-ink"
            >
              Esc
            </button>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Title
            </label>
            <input
              required
              value={winName}
              onChange={(e) => setWinName(e.target.value)}
              placeholder="Gym Check-In"
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="space-y-1">
            <span className="block font-mono text-2xs text-mute uppercase">
              Weekdays (IST)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_OPTIONS.map((d) => {
                const active = winWeekdays.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() =>
                      setWinWeekdays((prev) =>
                        prev.includes(d.key)
                          ? prev.length > 1
                            ? prev.filter((x) => x !== d.key)
                            : prev
                          : [...prev, d.key],
                      )
                    }
                    className={`rounded-sm border px-2.5 py-1 font-mono text-xs transition ${
                      active
                        ? "border-line-strong bg-ink/10 text-ink"
                        : "border-line bg-bg text-mute"
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Start Time (HH:mm IST)
              </label>
              <input
                required
                value={winStart}
                onChange={(e) => setWinStart(e.target.value)}
                pattern="^([01]?\d|2[0-3]):[0-5]\d$"
                placeholder="19:30"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink outline-hidden focus:border-ink"
              />
            </div>
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                End Time (Optional)
              </label>
              <input
                value={winEnd}
                onChange={(e) => setWinEnd(e.target.value)}
                placeholder="20:30"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink outline-hidden focus:border-ink"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Plain-English Rationale
            </label>
            <textarea
              required
              rows={2}
              value={winRationale}
              onChange={(e) => setWinRationale(e.target.value)}
              placeholder="Enforces evening gym consistency on Mon/Wed/Fri."
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={winVoice}
              onChange={(e) => setWinVoice(e.target.checked)}
              className="size-4 accent-ink"
            />
            <span>Include Telegram voice note briefing</span>
          </label>

          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => windowDialogRef.current?.close()}
              className="rounded-lg border border-line px-4 py-2 font-mono text-xs text-mute hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="rounded-lg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold text-bg uppercase hover:opacity-90"
            >
              {editingWindowId ? "Save Changes" : "Create Routine"}
            </button>
          </div>
        </form>
      </dialog>

      {/* Native <dialog> for Create / Edit Reminder */}
      <dialog
        ref={reminderDialogRef}
        className="m-auto w-full max-w-lg overscroll-contain rounded-xl border border-line bg-cd-surface p-6 text-ink backdrop:bg-black/75"
      >
        <form onSubmit={handleSaveReminder} className="space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="font-display text-lg font-bold text-ink uppercase">
              {editingReminderId ? "Edit Reminder" : "New Scheduled Reminder"}
            </h3>
            <button
              type="button"
              onClick={() => reminderDialogRef.current?.close()}
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-mute hover:text-ink"
            >
              Esc
            </button>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Title
            </label>
            <input
              value={remTitle}
              onChange={(e) => setRemTitle(e.target.value)}
              placeholder="Submit credit card bill"
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Message
            </label>
            <textarea
              required
              rows={2}
              value={remMessage}
              onChange={(e) => setRemMessage(e.target.value)}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Trigger Date & Time
              </label>
              <input
                required
                type="datetime-local"
                value={remDueAt}
                onChange={(e) => setRemDueAt(e.target.value)}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Recurrence
              </label>
              <select
                value={remRecurrence}
                onChange={(e) =>
                  setRemRecurrence(
                    e.target.value as "once" | "daily" | "weekly",
                  )
                }
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              >
                <option value="once">Once</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Plain-English Rationale
            </label>
            <textarea
              required
              rows={2}
              value={remRationale}
              onChange={(e) => setRemRationale(e.target.value)}
              placeholder="Prevents late payment fee on monthly statement."
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => reminderDialogRef.current?.close()}
              className="rounded-lg border border-line px-4 py-2 font-mono text-xs text-mute hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="rounded-lg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold text-bg uppercase hover:opacity-90"
            >
              {editingReminderId ? "Save Changes" : "Create Reminder"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
