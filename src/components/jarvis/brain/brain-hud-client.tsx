"use client";

import { SpatialImmersiveWorkspace } from "@/components/jarvis/spatial/spatial-shell";
import { useState } from "react";
import { BrainGraphCanvas } from "@/components/jarvis/brain/brain-graph-canvas";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import { cn } from "@/lib/cn";

import DetailsPanel from "./details-panel";
import { FactsPrivacyPanel } from "./facts-privacy-panel";
import FiltersPanel from "./filters-panel";
import HeaderPanel from "./header-panel";
import HistoryPanel from "./history-panel";
import IndexPanel from "./index-panel";
import MemoryPanel from "./memory-panel";
import RecallPanel from "./recall-panel";
import { useBrainWorkspace } from "./use-brain-workspace";
export function BrainHudClient() {
  const [viewMode, setViewMode] = useState<"graph" | "facts" | "index">(
    "graph",
  );
  const workspace = useBrainWorkspace();
  const {
    canvasRef,
    filteredData,
    selectedNodeId,
    highlightedIds,
    activeCluster,
    orbitClusterItems,
    subscribeSignals,
    handleSelectOrbitCluster,
    loadNodeDetail,
    setMobilePane,
    setSelectedNodeId,
    setNodeDetail,
    mobilePane,
    setStatusBanner,
    statusBanner,
  } = workspace;
  return (
    <SpatialImmersiveWorkspace title="Brain">
      <div
        data-pane={mobilePane}
        data-view={viewMode}
        className="jv-hud-stage jv-brain-stage relative h-screen w-screen overflow-hidden bg-cd-bg text-cd-text"
      >
        <div
          role="tablist"
          aria-label="Brain view"
          className="jv-brain-tabs fixed bottom-4 left-4 z-30 inline-flex gap-1 rounded-full border border-cd-line bg-cd-surface/90 p-1 backdrop-blur-md"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "graph"}
            onClick={() => setViewMode("graph")}
            className={cn(
              "min-h-8 rounded-full px-3 font-mono text-3xs uppercase transition-colors",
              viewMode === "graph"
                ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "text-cd-muted hover:text-cd-text",
            )}
          >
            Graph
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "facts"}
            onClick={() => setViewMode("facts")}
            className={cn(
              "min-h-8 rounded-full px-3 font-mono text-3xs uppercase transition-colors",
              viewMode === "facts"
                ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "text-cd-muted hover:text-cd-text",
            )}
          >
            Facts &amp; Privacy
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "index"}
            onClick={() => setViewMode("index")}
            className="min-h-8 rounded-full px-3 font-mono text-3xs uppercase aria-selected:bg-cd-btn-bg aria-selected:text-cd-btn-ink"
          >
            Index
          </button>
        </div>

        {viewMode !== "graph" ? (
          <div className="flex h-full flex-col overflow-hidden">
            <header className="jv-legacy-nav flex shrink-0 justify-center border-b border-cd-line bg-cd-bg/95 p-3 backdrop-blur-md">
              <JarvisHudNav compact />
            </header>
            {statusBanner ? (
              <div
                role={statusBanner.tone === "bad" ? "alert" : "status"}
                className="fixed top-20 right-4 z-30 max-w-md rounded-xl border border-cd-line-strong bg-cd-surface px-3.5 py-2 text-xs text-cd-text shadow-lg"
              >
                {statusBanner.text}
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {viewMode === "index" ? (
                <IndexPanel />
              ) : (
                <FactsPrivacyPanel onNotice={(n) => setStatusBanner(n)} />
              )}
            </div>
          </div>
        ) : (
          <>
            <BrainGraphCanvas
              ref={canvasRef}
              nodes={filteredData.nodes}
              edges={filteredData.edges}
              selectedNodeId={selectedNodeId}
              highlightedNodeIds={highlightedIds}
              activeCluster={activeCluster}
              clusterItems={orbitClusterItems}
              subscribeSignals={subscribeSignals}
              onSelectCluster={handleSelectOrbitCluster}
              onSelectNode={(n) => {
                if (n) {
                  void loadNodeDetail(n.id);
                  setMobilePane("inspect");
                } else {
                  setSelectedNodeId(null);
                  setNodeDetail(null);
                }
              }}
            />

            {/* Top Center Header & Status Pill (matches /today) */}
            <HeaderPanel {...workspace} />

            {/* Left Floating Rail (matches /today w-[264px]) */}
            <aside
              className={cn(
                "jv-hud-left absolute inset-y-4 left-4 z-20 w-[264px] flex-col gap-2.5 overflow-y-auto",
                mobilePane === "filters"
                  ? "top-36 right-4 bottom-28 flex w-auto lg:inset-y-4 lg:right-auto lg:w-[264px]"
                  : "hidden lg:flex",
              )}
            >
              {/* Memory Pulse · Live Graph */}
              <FiltersPanel {...workspace} />

              {/* Brain Operations */}
              <MemoryPanel {...workspace} />
            </aside>

            {/* Right Floating Rail (matches /today w-[316px]) */}
            <aside
              className={cn(
                "jv-hud-right absolute inset-y-4 right-4 z-20 w-[316px] flex-col gap-2.5 overflow-hidden",
                mobilePane === "inspect"
                  ? "top-36 bottom-28 left-4 flex w-auto lg:inset-y-4 lg:left-auto lg:w-[316px]"
                  : "hidden lg:flex",
              )}
            >
              {/* Dynamic Inspector + Provenance & Links */}
              <DetailsPanel {...workspace} />

              {/* Brain Telemetry · SSE Trace (matches /today Glass-box Trace) */}
              <HistoryPanel {...workspace} />
            </aside>

            {/* Bottom Center Hybrid RAG Retrieval Dock (matches /today Command Dock) */}
            <RecallPanel {...workspace} />
          </>
        )}
      </div>
    </SpatialImmersiveWorkspace>
  );
}
