import { statusBadgeClasses } from "./schedules-model";
import type { SchedulesWorkspace } from "./use-schedules-workspace";
export default function ScheduledJobsPanel({
  data,
  assistantName,
  busyKey,
  runApi,
  openEditWindowModal,
  openEditReminderModal,
}: SchedulesWorkspace) {
  return (
    <>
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
    </>
  );
}
