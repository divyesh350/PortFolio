import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";
import type { TodayWorkspace } from "./use-today-workspace";
export default function TracePanel({
  events,
  activeRuns,
  setCancelError,
  fetchToday,
  cancelError,
  setInspector,
  setMobilePane,
  coreRef,
  traceEndRef,
}: TodayWorkspace) {
  return (
    <>
      <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Live activity
          </span>
          <span className="font-mono text-3xs text-cd-faint">
            {events.length} events
          </span>
        </div>
        {activeRuns.map((run) => (
          <div key={run.id} className="flex justify-between gap-3 py-2 text-xs">
            <span className="truncate">{run.title}</span>
            <button
              type="button"
              onClick={async () => {
                setCancelError("");
                try {
                  const res = await fetch(
                    "/api/jarvis/runs/" +
                      encodeURIComponent(run.id) +
                      "/cancel",
                    { method: "POST" },
                  );
                  if (!res.ok) throw Error();
                  await fetchToday(false);
                } catch {
                  setCancelError("Could not confirm cancellation.");
                }
              }}
            >
              Stop run
            </button>
          </div>
        ))}
        {cancelError && <p role="alert">{cancelError}</p>}
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {events.length === 0 ? (
            <p className="py-4 text-center font-mono text-2xs text-cd-faint">
              Run a prompt, skill, or vault sync to watch live traces.
            </p>
          ) : (
            events.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => {
                  setInspector({ kind: "event", event: ev });
                  setMobilePane("right");
                  coreRef.current?.pulseRegion(ev.regionId, null, 2000);
                }}
                className={cn(
                  "grid w-full grid-cols-[54px_1fr] gap-2 border-l-2 px-2 py-1.5 text-left transition-colors",
                  ev.status === "error"
                    ? "border-cd-bad bg-cd-bad/10"
                    : ev.status === "running"
                      ? "border-cd-ok bg-cd-ok/10"
                      : ev.status === "pending_approval"
                        ? "border-cd-warn bg-cd-warn/10"
                        : "border-cd-text bg-cd-surface-2/60 hover:bg-cd-surface-2",
                )}
              >
                <span className="font-mono text-3xs text-cd-muted">
                  {ev.latencyMs != null
                    ? `${(ev.latencyMs / 1000).toFixed(1)}s`
                    : formatIstTime(ev.createdAt) || "live"}
                </span>
                <span className="min-w-0">
                  <em className="block truncate font-mono text-3xs text-cd-muted uppercase not-italic">
                    {ev.eventType}
                    {ev.toolName ? ` · ${ev.toolName}` : ` · ${ev.regionId}`}
                  </em>
                  <span className="block truncate text-xs text-cd-text">
                    {ev.eventType === "decision" &&
                    ev.payload &&
                    typeof ev.payload === "object"
                      ? `${String((ev.payload as { provider?: string }).provider ?? "")}/${String((ev.payload as { model?: string }).model ?? "")} · conf ${Number((ev.payload as { confidence?: number }).confidence ?? 0).toFixed(2)}`
                      : ev.summary}
                  </span>
                </span>
              </button>
            ))
          )}
          <div ref={traceEndRef} />
        </div>
      </section>
    </>
  );
}
