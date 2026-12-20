import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function HistoryPanel({ brainEvents }: BrainWorkspace) {
  return (
    <>
      <section className="flex min-h-0 flex-[0.75] flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Brain trace · SSE
          </span>
          <span className="font-mono text-3xs text-cd-faint">
            {brainEvents.length} events
          </span>
        </div>
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {brainEvents.length === 0 ? (
            <p className="py-4 text-center font-mono text-2xs text-cd-faint">
              Recall memory, sync Obsidian, or compact clusters to stream live
              Brain traces.
            </p>
          ) : (
            brainEvents.map((ev) => (
              <div
                key={ev.id}
                className={cn(
                  "grid grid-cols-[48px_1fr] gap-2 border-l-2 px-2 py-1.5 text-left",
                  ev.status === "error"
                    ? "border-cd-bad bg-cd-bad/10"
                    : ev.status === "running"
                      ? "border-cd-ok bg-cd-ok/10"
                      : "border-cd-text bg-cd-surface-2/60",
                )}
              >
                <span className="font-mono text-3xs text-cd-muted">
                  {ev.latencyMs != null
                    ? `${(ev.latencyMs / 1000).toFixed(1)}s`
                    : formatIstTime(ev.createdAt) || "live"}
                </span>
                <div className="min-w-0">
                  <div className="truncate font-mono text-3xs text-cd-muted uppercase">
                    {ev.toolName || ev.regionId}
                  </div>
                  <div className="truncate text-xs text-cd-text">
                    {ev.summary}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}
