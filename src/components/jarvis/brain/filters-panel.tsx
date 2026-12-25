import { cn } from "@/lib/cn";
import { Search, X } from "lucide-react";
import { EDGE_TYPES, NODE_TYPES } from "./brain-model";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function FiltersPanel({
  graph,
  nodeTypeCounts,
  totalGraphNodes,
  activeCluster,
  handleSelectOrbitCluster,
  search,
  setSearch,
  setPublicOnly,
  publicOnly,
  setIncludeHistory,
  includeHistory,
  isFiltered,
  handleResetFilters,
  enabledNodeTypes,
  toggleSet,
  setEnabledNodeTypes,
  enabledEdgeTypes,
  setEnabledEdgeTypes,
}: BrainWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Memory pulse · live graph
          </span>
          <span className="font-mono text-3xs text-cd-faint">
            {graph?.nodes.length ?? 0}
          </span>
        </div>
        <div className="space-y-2">
          {NODE_TYPES.slice(0, 5).map((nt) => {
            const count = nodeTypeCounts.counts[nt.id] ?? 0;
            const pct = Math.min(
              100,
              Math.round((count / totalGraphNodes) * 100),
            );
            const isActive = activeCluster === nt.id;
            return (
              <button
                key={nt.id}
                type="button"
                onClick={() => handleSelectOrbitCluster(nt.id)}
                className="grid w-full grid-cols-[62px_1fr_32px] items-center gap-2 text-left transition-opacity hover:opacity-100"
              >
                <span
                  className={cn(
                    "truncate font-mono text-3xs uppercase",
                    isActive ? "font-semibold text-cd-text" : "text-cd-muted",
                  )}
                >
                  {nt.orbitLabel}
                </span>
                <div className="h-1 overflow-hidden rounded-full bg-cd-line">
                  <div
                    className="h-full bg-cd-text transition-[width] duration-300"
                    style={{ width: `${Math.max(count > 0 ? 6 : 0, pct)}%` }}
                  />
                </div>
                <span className="text-right font-mono text-2xs text-cd-text">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="mt-2.5 flex items-center justify-between border-t border-cd-line/70 pt-2 font-mono text-3xs text-cd-muted uppercase">
          <span>Embedded {nodeTypeCounts.embeddedCount}</span>
          <span>Public {nodeTypeCounts.publicCount}</span>
        </div>
      </section>
      {/* Search & Firewall */}
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
          Search &amp; firewall
        </div>
        <div className="relative">
          <Search
            className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-cd-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter nodes, #tags, entity…"
            className="w-full rounded-lg border border-cd-line bg-cd-bg/70 py-1.5 pr-7 pl-8 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear filter"
              className="absolute top-1/2 right-2 -translate-y-1/2 text-cd-faint hover:text-cd-text"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setPublicOnly((p) => !p)}
            className={cn(
              "rounded-md border px-2 py-1 font-mono text-3xs uppercase transition-colors",
              publicOnly
                ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "border-cd-line text-cd-muted hover:text-cd-text",
            )}
          >
            Public only
          </button>
          <button
            type="button"
            onClick={() => setIncludeHistory((p) => !p)}
            className={cn(
              "rounded-md border px-2 py-1 font-mono text-3xs uppercase transition-colors",
              includeHistory
                ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "border-cd-line text-cd-muted hover:text-cd-text",
            )}
          >
            History
          </button>
        </div>
      </section>
      {/* Node Layers */}
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Node layers
          </span>
          {isFiltered ? (
            <button
              type="button"
              onClick={handleResetFilters}
              className="font-mono text-3xs text-cd-muted uppercase hover:text-cd-text"
            >
              Reset
            </button>
          ) : null}
        </div>
        <div className="space-y-1">
          {NODE_TYPES.map((nt) => {
            const on = enabledNodeTypes.has(nt.id);
            const count = nodeTypeCounts.counts[nt.id] ?? 0;
            return (
              <button
                key={nt.id}
                type="button"
                onClick={() => toggleSet(setEnabledNodeTypes, nt.id)}
                className={cn(
                  "flex w-full items-center justify-between rounded-md border px-2 py-1 text-left font-mono text-3xs uppercase transition-colors",
                  on
                    ? "border-cd-line-strong bg-cd-surface-2/80 text-cd-text"
                    : "border-transparent text-cd-faint hover:text-cd-muted",
                )}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <span className="text-2xs opacity-80">{nt.glyph}</span>
                  <span className="truncate">{nt.label}</span>
                </span>
                <span className="shrink-0 text-cd-muted">{count}</span>
              </button>
            );
          })}
        </div>
      </section>
      {/* Link Relationships */}
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
          Link topology
        </div>
        <div className="space-y-1">
          {EDGE_TYPES.map((et) => {
            const on = enabledEdgeTypes.has(et.id);
            const count = graph?.stats.edgeCounts?.[et.id] ?? 0;
            return (
              <button
                key={et.id}
                type="button"
                onClick={() => toggleSet(setEnabledEdgeTypes, et.id)}
                className={cn(
                  "flex w-full items-center justify-between rounded-md border px-2 py-1 text-left font-mono text-3xs uppercase transition-colors",
                  on
                    ? "border-cd-line-strong bg-cd-surface-2/80 text-cd-text"
                    : "border-transparent text-cd-faint hover:text-cd-muted",
                )}
              >
                <span className="truncate">{et.label}</span>
                <span className="shrink-0 text-cd-muted">{count}</span>
              </button>
            );
          })}
        </div>
      </section>
    </>
  );
}
