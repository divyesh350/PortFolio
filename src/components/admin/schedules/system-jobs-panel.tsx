import { engineBadgeMeta, statusBadgeClasses } from "./schedules-model";
import type { SchedulesWorkspace } from "./use-schedules-workspace";
export default function SystemJobsPanel({
  data,
  busyKey,
  runApi,
}: SchedulesWorkspace) {
  return (
    <>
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
    </>
  );
}
