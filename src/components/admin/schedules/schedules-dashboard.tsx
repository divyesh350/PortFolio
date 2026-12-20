"use client";
import { PageHeader } from "@/components/admin/page-header";
import CronRunsPanel from "./cron-runs-panel";
import ReminderDialogPanel from "./reminder-dialog-panel";
import ScheduledJobsPanel from "./scheduled-jobs-panel";
import { SchedulesHubClientData } from "./schedules-model";
import SystemJobsPanel from "./system-jobs-panel";
import { useSchedulesWorkspace } from "./use-schedules-workspace";
import WindowDialogPanel from "./window-dialog-panel";
export type {
  SchedulesHubClientData,
  SerializedCronLog,
  SerializedExecutionEngines,
  SerializedReminder,
  SerializedScheduleWindow,
  SerializedSystemJob,
} from "./schedules-model";
export function SchedulesDashboard({
  initialData,
}: {
  initialData: SchedulesHubClientData;
}) {
  const workspace = useSchedulesWorkspace({ initialData });
  const {
    assistantName,
    openNewWindowModal,
    openNewReminderModal,
    banner,
    data,
  } = workspace;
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
      <SystemJobsPanel {...workspace} />

      {/* Section 2: AI & User Scheduled Jobs */}
      <ScheduledJobsPanel {...workspace} />

      {/* Section 3: Recent Cron Run Logs */}
      <CronRunsPanel {...workspace} />

      {/* Native <dialog> for Create / Edit Schedule Window */}
      <WindowDialogPanel {...workspace} />

      {/* Native <dialog> for Create / Edit Reminder */}
      <ReminderDialogPanel {...workspace} />
    </div>
  );
}
