import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import { cn } from "@/lib/cn";
import type { TodayWorkspace } from "./use-today-workspace";
export default function HeaderPanel({
  snapshot,
  phase,
  workers,
  connected,
  activeRuns,
  turning,
  statusText,
  apps,
  coreRef,
  setApps,
  setMobilePane,
  mobilePane,
}: TodayWorkspace) {
  return (
    <>
      <header className="jv-hud-heading pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 lg:right-84 lg:left-71">
        <JarvisHudNav compact />
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-[0.16em] text-cd-text uppercase">
            {snapshot?.assistantName || "JARVIS"}
          </h1>
          <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            {phase} · {workers} background ·{" "}
            {connected ? "Live" : "Reconnecting"}
          </p>
          <div className="pointer-events-auto mt-1.5 inline-flex items-center gap-2 rounded-full border border-cd-line bg-cd-surface/80 px-3 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md">
            <span
              className={cn(
                "size-1.5 rounded-full",
                activeRuns.length > 0 || turning
                  ? "animate-ping bg-cd-ok"
                  : connected
                    ? "animate-pulse bg-cd-text"
                    : "bg-cd-warn",
              )}
            />
            <span className="max-w-85 truncate">{statusText}</span>
          </div>
        </div>

        <div className="ja-switch">
          <button
            type="button"
            aria-pressed={apps}
            onClick={() => {
              coreRef.current?.closeLoom();
              setApps(true);
            }}
          >
            Apps
          </button>
          <button
            type="button"
            aria-pressed={!apps}
            onClick={() => setApps(false)}
          >
            Tools
          </button>
        </div>
        {/* Mobile pane switcher */}
        <div className="jv-hud-switch pointer-events-auto flex items-center gap-1 rounded-full border border-cd-line bg-cd-surface/85 p-1 backdrop-blur-md lg:hidden">
          {(
            [
              ["core", "Core"],
              ["left", "My day"],
              ["right", "Operations"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMobilePane(id)}
              className={cn(
                "rounded-full px-3 py-1 font-mono text-3xs tracking-wider uppercase",
                mobilePane === id
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "text-cd-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
    </>
  );
}
