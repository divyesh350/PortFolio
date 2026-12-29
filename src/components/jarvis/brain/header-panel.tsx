import {
  JarvisHudNav,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { cn } from "@/lib/cn";
import { Compass, Maximize2, Minus, Plus } from "lucide-react";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function HeaderPanel({
  ragLoading,
  busyAction,
  activeRuns,
  connected,
  statusText,
  canvasRef,
  statusBanner,
  setStatusBanner,
  setMobilePane,
  mobilePane,
}: BrainWorkspace) {
  return (
    <>
      <header className="jv-hud-heading pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 lg:right-[336px] lg:left-[284px]">
        <JarvisHudNav compact />
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-[0.16em] text-cd-text uppercase">
            BRAIN
          </h1>
          <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Hippocampus · memory references &amp; link topology
          </p>
          <div className="pointer-events-auto mt-1.5 inline-flex items-center gap-2 rounded-full border border-cd-line bg-cd-surface/80 px-3 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md">
            <span
              className={cn(
                "size-1.5 rounded-full",
                ragLoading || busyAction || activeRuns.length > 0
                  ? "animate-ping bg-cd-ok"
                  : connected
                    ? "animate-pulse bg-cd-text"
                    : "bg-cd-warn",
              )}
            />
            <span className="max-w-[300px] truncate">{statusText}</span>
            <div className="flex items-center gap-1 border-l border-cd-line pl-2 text-cd-muted">
              <button
                type="button"
                onClick={() => canvasRef.current?.zoomBy(1.22)}
                className="rounded-sm p-0.5 transition-colors hover:text-cd-text"
                title="Zoom in"
                aria-label="Zoom in"
              >
                <Plus className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.zoomBy(0.82)}
                className="rounded-sm p-0.5 transition-colors hover:text-cd-text"
                title="Zoom out"
                aria-label="Zoom out"
              >
                <Minus className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.fitGraph()}
                className="rounded-sm p-0.5 transition-colors hover:text-cd-text"
                title="Fit graph"
                aria-label="Fit graph"
              >
                <Maximize2 className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.resetView()}
                className="rounded-sm p-0.5 transition-colors hover:text-cd-text"
                title="Reset camera"
                aria-label="Reset camera"
              >
                <Compass className="size-3" />
              </button>
            </div>
          </div>
        </div>

        {statusBanner ? (
          <div className="pointer-events-auto w-full max-w-[460px]">
            <JarvisStatusBanner
              notice={statusBanner}
              onDismiss={() => setStatusBanner(null)}
            />
          </div>
        ) : null}

        {/* Mobile pane switcher */}
        <div className="jv-hud-switch pointer-events-auto flex items-center gap-1 rounded-full border border-cd-line bg-cd-surface/85 p-1 backdrop-blur-md lg:hidden">
          {(
            [
              ["graph", "Graph"],
              ["filters", "Pulse & Layers"],
              ["inspect", "References & Trace"],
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
