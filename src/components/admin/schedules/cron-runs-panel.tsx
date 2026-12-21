import { engineBadgeMeta, statusBadgeClasses } from "./schedules-model";
import type { SchedulesWorkspace } from "./use-schedules-workspace";
export default function CronRunsPanel(props: Pick<SchedulesWorkspace, "data">) {
  const { data } = props;
  return (
    <>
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
    </>
  );
}
