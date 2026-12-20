"use client";
import { BrainGraphCanvas } from "@/components/jarvis/brain/brain-graph-canvas";
import { cn } from "@/lib/cn";

import DetailsPanel from "./details-panel";
import FiltersPanel from "./filters-panel";
import HeaderPanel from "./header-panel";
import HistoryPanel from "./history-panel";
import MemoryPanel from "./memory-panel";
import RecallPanel from "./recall-panel";
import { useBrainWorkspace } from "./use-brain-workspace";
export function BrainHudClient() {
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
  } = workspace;
  return (
    <div className="relative h-screen w-screen overflow-hidden bg-cd-bg text-cd-text">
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
          "absolute inset-y-4 left-4 z-20 w-[264px] flex-col gap-2.5 overflow-y-auto",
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
          "absolute inset-y-4 right-4 z-20 w-[316px] flex-col gap-2.5 overflow-hidden",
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
    </div>
  );
}
