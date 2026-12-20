import { X } from "lucide-react";
import Link from "next/link";
import type { TodayWorkspace } from "./use-today-workspace";
export default function InspectorPanel({
  inspector,
  handleTriggerAction,
  coreRef,
}: TodayWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        {inspector.kind === "region" ? (
          <>
            <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Selected region
            </div>
            <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
              {inspector.region.name}
            </h2>
            <div className="font-mono text-3xs text-cd-muted uppercase">
              {inspector.region.anatomy}
            </div>
            <p className="mt-1.5 text-xs text-cd-muted">
              {inspector.region.description}
            </p>
          </>
        ) : inspector.kind === "tool" ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Tool · {inspector.tool.category}
              </span>
              <span className="font-mono text-3xs text-cd-text uppercase">
                {inspector.tool.status}
              </span>
            </div>
            <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
              {inspector.tool.name}
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              {inspector.tool.healthDetail}
            </p>
            <div className="mt-2 flex flex-wrap gap-1">
              {inspector.tool.tools.map((sub) => (
                <span
                  key={sub.name}
                  className="rounded-sm border border-cd-line bg-cd-bg/60 px-1.5 py-0.5 font-mono text-3xs text-cd-text-soft"
                >
                  {sub.name}
                  {sub.approval ? " · gated" : ""}
                </span>
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <Link
                href={inspector.tool.href}
                className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase no-underline hover:border-cd-text"
              >
                Open
              </Link>
              {inspector.tool.id === "obsidian" ||
              inspector.tool.id === "brain_rag" ? (
                <button
                  type="button"
                  onClick={() =>
                    void handleTriggerAction(
                      inspector.tool.id === "obsidian"
                        ? "vault_sync"
                        : "brain_compact",
                    )
                  }
                  className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                >
                  {inspector.tool.id === "obsidian"
                    ? "Sync now"
                    : "Compact now"}
                </button>
              ) : null}
            </div>
          </>
        ) : inspector.kind === "loom" ? (
          <>
            <div className="flex items-center justify-between">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Orbit · {inspector.loom.orbitItem.category}
              </span>
              <button
                type="button"
                onClick={() => coreRef.current?.closeLoom()}
                className="text-cd-muted hover:text-cd-text"
                aria-label="Close orbit branch"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
              {inspector.loom.leafLabel || inspector.loom.orbitItem.title}
            </h2>
            <div className="font-mono text-3xs text-cd-muted">
              {inspector.loom.orbitItem.title} › {inspector.loom.groupLabel}
              {inspector.loom.leafLabel ? ` › ${inspector.loom.leafLabel}` : ""}
            </div>
            <p className="mt-1.5 text-xs text-cd-muted">
              {inspector.loom.orbitItem.description}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Link
                href={inspector.loom.orbitItem.href}
                className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase no-underline hover:border-cd-text"
              >
                Open
              </Link>
              {inspector.loom.orbitItem.actionKind ? (
                <button
                  type="button"
                  onClick={() =>
                    void handleTriggerAction(
                      inspector.loom.orbitItem.actionKind,
                    )
                  }
                  className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                >
                  Re-run
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Trace event · {inspector.event.eventType}
            </div>
            <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
              {inspector.event.toolName || inspector.event.regionId}
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              {inspector.event.summary}
            </p>
            {inspector.event.payload ? (
              <pre className="mt-2 max-h-20 overflow-auto rounded-sm bg-cd-bg/80 p-1.5 font-mono text-3xs text-cd-text-soft">
                {JSON.stringify(inspector.event.payload, null, 2)}
              </pre>
            ) : null}
          </>
        )}
      </section>
    </>
  );
}
