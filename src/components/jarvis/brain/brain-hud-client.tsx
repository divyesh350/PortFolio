/**
 * @file brain-hud-client.tsx
 * @description Spatial Brain Knowledge Graph HUD mirroring the Today Neural Core
 *              Command Deck with concentric Memory Pulse, cluster orbital navigation,
 *              provenance inspector, live SSE telemetry, and Bottom Center Recall Dock.
 *
 * @responsibilities
 * - Coordinates graph fetching, layer/relationship filtering, and Radix memory creation
 * - Streams real-time Brain/RAG/Obsidian events via useJarvisLiveStream
 * - Hosts the Bottom Center Hybrid RAG Recall Dock with floating result drawer
 * - Displays upstream source provenance and bidirectional link traversal on the Right Rail
 *
 * @dependencies
 * - BrainGraphCanvas: Spatial force + orbital canvas
 * - JarvisHudNav / JarvisStatusBanner: Shared monochrome HUD chrome
 * - ConfirmDialog / Dialog / Button: Accessible Radix UI primitives
 * - useJarvisLiveStream: Live SSE telemetry hook
 *
 * @usedBy
 * - src/app/(jarvis)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  FileText,
  Link2,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  BrainGraphCanvas,
  type BrainGraphHandle,
  type OrbitClusterItem,
} from "@/components/jarvis/brain/brain-graph-canvas";
import {
  type JarvisBannerNotice,
  JarvisHudNav,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import type {
  BrainEdgeDto,
  BrainGraphDto,
  BrainNodeDetailDto,
  BrainNodeDto,
  BrainRetrieveResultDto,
} from "@/components/jarvis/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";

const NODE_TYPES: Array<{
  id: BrainNodeDto["nodeType"];
  label: string;
  orbitLabel: string;
  glyph: string;
}> = [
  { id: "memory", label: "Memories", orbitLabel: "Memories", glyph: "●" },
  { id: "note", label: "Obsidian Notes", orbitLabel: "Obsidian", glyph: "■" },
  {
    id: "source",
    label: "Sources (Docs)",
    orbitLabel: "Sources",
    glyph: "◆",
  },
  { id: "life", label: "Life OS Goals", orbitLabel: "Life OS", glyph: "⬢" },
  { id: "hub", label: "Tags & Entities", orbitLabel: "Entities", glyph: "#" },
  { id: "ghost", label: "Unresolved", orbitLabel: "Ghosts", glyph: "◌" },
];

const EDGE_TYPES: Array<{ id: BrainEdgeDto["edgeType"]; label: string }> = [
  { id: "sourced_from", label: "Sourced From" },
  { id: "wikilink", label: "Wikilinks" },
  { id: "semantic_similarity", label: "Semantic ≥74%" },
  { id: "shared_entity", label: "Shared Entity" },
  { id: "tagged_with", label: "Shared Tag" },
  { id: "life_hierarchy", label: "Life Hierarchy" },
  { id: "supersedes", label: "History" },
];

const QUICK_RECALLS = [
  "What projects and skills are on my resume?",
  "Current goals and active priorities",
  "Active rules and personal preferences",
  "Recent architecture notes",
] as const;

export function BrainHudClient() {
  const [graph, setGraph] = useState<BrainGraphDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [includeHistory, setIncludeHistory] = useState(false);
  const [publicOnly, setPublicOnly] = useState(false);
  const [activeCluster, setActiveCluster] = useState<
    BrainNodeDto["nodeType"] | "all"
  >("all");
  const [enabledNodeTypes, setEnabledNodeTypes] = useState<Set<string>>(
    () => new Set(["memory", "note", "source", "life", "hub", "ghost"]),
  );
  const [enabledEdgeTypes, setEnabledEdgeTypes] = useState<Set<string>>(
    () =>
      new Set([
        "sourced_from",
        "wikilink",
        "semantic_similarity",
        "shared_entity",
        "tagged_with",
        "life_hierarchy",
        "supersedes",
      ]),
  );

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeDetail, setNodeDetail] = useState<BrainNodeDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [ragQuery, setRagQuery] = useState("");
  const [ragLoading, setRagLoading] = useState(false);
  const [ragResult, setRagResult] = useState<BrainRetrieveResultDto | null>(
    null,
  );

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [newMem, setNewMem] = useState({
    title: "",
    content: "",
    category: "personal",
    kind: "fact",
    entityKey: "",
    isPublic: false,
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<JarvisBannerNotice | null>(
    null,
  );
  const [mobilePane, setMobilePane] = useState<"graph" | "filters" | "inspect">(
    "graph",
  );

  const canvasRef = useRef<BrainGraphHandle | null>(null);
  const { activeRuns, events, connected, subscribeSignals } =
    useJarvisLiveStream();

  const fetchGraph = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        include_history: String(includeHistory),
        include_hubs: "true",
        public_only: String(publicOnly),
      });
      const res = await fetch(`/api/brain/graph?${params.toString()}`, {
        cache: "no-store",
      });
      if (res.ok) {
        setGraph((await res.json()) as BrainGraphDto);
      }
    } catch (err) {
      console.error("Failed to fetch /api/brain/graph:", err);
    } finally {
      setLoading(false);
    }
  }, [includeHistory, publicOnly]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({
      include_history: String(includeHistory),
      include_hubs: "true",
      public_only: String(publicOnly),
    });
    fetch(`/api/brain/graph?${params.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<BrainGraphDto>) : null))
      .then((data) => {
        if (active && data) setGraph(data);
      })
      .catch((err) => {
        console.error("Failed to fetch /api/brain/graph:", err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [includeHistory, publicOnly]);

  const loadNodeDetail = useCallback(async (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setDetailLoading(true);
    try {
      const res = await fetch(
        `/api/brain/nodes/${encodeURIComponent(nodeId)}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        setNodeDetail((await res.json()) as BrainNodeDetailDto);
      }
    } catch (err) {
      console.error("Failed to fetch node detail:", err);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const nodeTypeCounts = useMemo(() => {
    const counts: Record<string, number> = {
      memory: 0,
      note: 0,
      source: 0,
      life: 0,
      hub: 0,
      ghost: 0,
    };
    let publicCount = 0;
    let embeddedCount = 0;
    for (const n of graph?.nodes ?? []) {
      counts[n.nodeType] = (counts[n.nodeType] ?? 0) + 1;
      if (n.isPublic) publicCount += 1;
      if (n.hasEmbedding) embeddedCount += 1;
    }
    return { counts, publicCount, embeddedCount };
  }, [graph]);

  const orbitClusterItems = useMemo<OrbitClusterItem[]>(() => {
    const total = graph?.nodes.length ?? 0;
    return [
      { id: "all", label: "All", count: total },
      ...NODE_TYPES.map((nt) => ({
        id: nt.id,
        label: nt.orbitLabel,
        count: nodeTypeCounts.counts[nt.id] ?? 0,
      })),
    ];
  }, [graph?.nodes.length, nodeTypeCounts.counts]);

  const topAnchors = useMemo(() => {
    const list = graph?.nodes ?? [];
    return [...list]
      .sort((a, b) => (b.degree ?? 0) - (a.degree ?? 0))
      .slice(0, 6);
  }, [graph?.nodes]);

  const brainEvents = useMemo(() => {
    const relevant = events.filter(
      (ev) =>
        ev.regionId === "rag" ||
        ev.toolId === "brain_rag" ||
        ev.toolId === "obsidian",
    );
    return (relevant.length > 0 ? relevant : events).slice(-8).reverse();
  }, [events]);

  const filteredData = useMemo(() => {
    const rawNodes = graph?.nodes ?? [];
    const rawEdges = graph?.edges ?? [];
    const q = search.trim().toLowerCase();

    const visibleNodes = rawNodes.filter((n) => {
      if (!enabledNodeTypes.has(n.nodeType)) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        (n.sublabel?.toLowerCase().includes(q) ?? false) ||
        (n.content?.toLowerCase().includes(q) ?? false) ||
        (n.entityKey?.toLowerCase().includes(q) ?? false) ||
        (n.tags?.some((t) => t.toLowerCase().includes(q)) ?? false)
      );
    });

    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = rawEdges.filter(
      (e) =>
        enabledEdgeTypes.has(e.edgeType) &&
        visibleIds.has(e.source) &&
        visibleIds.has(e.target),
    );

    return { nodes: visibleNodes, edges: visibleEdges };
  }, [graph, search, enabledNodeTypes, enabledEdgeTypes]);

  const highlightedIds = useMemo(
    () => new Set(ragResult?.matchedNodeIds ?? []),
    [ragResult],
  );

  const toggleSet = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string,
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSelectOrbitCluster = (
    cluster: BrainNodeDto["nodeType"] | "all",
  ) => {
    setActiveCluster((prev) => (prev === cluster ? "all" : cluster));
    if (cluster !== "all") {
      setEnabledNodeTypes((prev) => {
        if (prev.has(cluster)) return prev;
        const next = new Set(prev);
        next.add(cluster);
        return next;
      });
      const matched = (graph?.nodes ?? [])
        .filter((n) => n.nodeType === cluster)
        .map((n) => n.id);
      if (matched.length > 0) {
        canvasRef.current?.pulseNodes(matched);
      }
    }
  };

  const handleResetFilters = () => {
    setSearch("");
    setActiveCluster("all");
    setEnabledNodeTypes(
      new Set(["memory", "note", "source", "life", "hub", "ghost"]),
    );
    setEnabledEdgeTypes(
      new Set([
        "sourced_from",
        "wikilink",
        "semantic_similarity",
        "shared_entity",
        "tagged_with",
        "life_hierarchy",
        "supersedes",
      ]),
    );
  };

  const handleRetrieve = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query || ragLoading) return;
    setRagLoading(true);
    setRagQuery(query);
    try {
      const res = await fetch("/api/brain/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          topK: 6,
          publicOnly,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as BrainRetrieveResultDto;
        setRagResult(data);
        if (data.matchedNodeIds.length > 0) {
          canvasRef.current?.pulseNodes(data.matchedNodeIds);
        }
        const firstMatch = data.matchedNodeIds[0];
        if (firstMatch) {
          void loadNodeDetail(firstMatch);
          canvasRef.current?.focusNode(firstMatch);
        }
      } else {
        setStatusBanner({
          tone: "bad",
          text: "Hybrid RAG retrieval failed — check backend status.",
        });
      }
    } catch {
      setStatusBanner({
        tone: "bad",
        text: "Network error running Hybrid RAG retrieval.",
      });
    } finally {
      setRagLoading(false);
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMem.content.trim()) return;
    setBusyAction("create");
    try {
      const res = await fetch("/api/brain/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newMem.title.trim() || null,
          content: newMem.content.trim(),
          category: newMem.category,
          kind: newMem.kind,
          entityKey: newMem.entityKey.trim() || null,
          isPublic: newMem.isPublic,
        }),
      });
      if (res.ok) {
        const created = (await res.json()) as { nodeId: string };
        setAddDialogOpen(false);
        setNewMem({
          title: "",
          content: "",
          category: "personal",
          kind: "fact",
          entityKey: "",
          isPublic: false,
        });
        setStatusBanner({
          tone: "ok",
          text: "Memory saved, embedded, and linked into Brain.",
        });
        await fetchGraph();
        void loadNodeDetail(created.nodeId);
        canvasRef.current?.pulseNodes([created.nodeId]);
      } else {
        setStatusBanner({
          tone: "bad",
          text: "Failed to save memory.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePublic = async (node: BrainNodeDto) => {
    if (node.nodeType !== "memory") return;
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(node.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublic: !node.isPublic }),
      },
    );
    if (res.ok) {
      setStatusBanner({
        tone: "ok",
        text: `Marked "${node.label}" as ${!node.isPublic ? "public-safe" : "private"}.`,
      });
      await fetchGraph();
      void loadNodeDetail(node.id);
    }
  };

  const handleDeleteMemory = async (node: BrainNodeDto) => {
    if (node.nodeType !== "memory") return;
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(node.id)}`,
      { method: "DELETE" },
    );
    if (res.ok) {
      setSelectedNodeId(null);
      setNodeDetail(null);
      setStatusBanner({
        tone: "ok",
        text: `Archived memory "${node.label}".`,
      });
      await fetchGraph();
    }
  };

  const handleSyncVault = async () => {
    setBusyAction("sync");
    try {
      const res = await fetch("/api/obsidian/sync", { method: "POST" });
      await fetchGraph();
      setStatusBanner({
        tone: res.ok ? "ok" : "bad",
        text: res.ok
          ? "Obsidian vault synced and re-indexed."
          : "Vault sync returned an error.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompact = async () => {
    setBusyAction("compact");
    try {
      const res = await fetch("/api/brain/compact", { method: "POST" });
      await fetchGraph();
      setStatusBanner({
        tone: res.ok ? "ok" : "bad",
        text: res.ok
          ? "Memory compaction & semantic linking completed."
          : "Memory compaction returned an error.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const groupedLinks = useMemo(() => {
    const groups = new Map<string, BrainNodeDetailDto["links"]>();
    for (const l of nodeDetail?.links ?? []) {
      const list = groups.get(l.edgeType) ?? [];
      list.push(l);
      groups.set(l.edgeType, list);
    }
    return Array.from(groups.entries());
  }, [nodeDetail?.links]);

  const totalGraphNodes = Math.max(1, graph?.nodes.length ?? 1);
  const statusText = useMemo(() => {
    if (ragLoading) return "Recalling · Hybrid RAG query";
    if (busyAction === "sync") return "Syncing Obsidian Vault…";
    if (busyAction === "compact") return "Compacting memory clusters…";
    if (loading) return "Connecting Hippocampus…";
    return `${filteredData.nodes.length} nodes · ${filteredData.edges.length} links · ${nodeTypeCounts.publicCount} public · ${
      connected ? "SSE live" : "offline"
    }`;
  }, [
    ragLoading,
    busyAction,
    loading,
    filteredData.nodes.length,
    filteredData.edges.length,
    nodeTypeCounts.publicCount,
    connected,
  ]);

  const isFiltered =
    search.trim().length > 0 ||
    activeCluster !== "all" ||
    enabledNodeTypes.size < NODE_TYPES.length ||
    enabledEdgeTypes.size < EDGE_TYPES.length;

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
      <header className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 lg:right-[336px] lg:left-[284px]">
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
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-cd-line bg-cd-surface/85 p-1 backdrop-blur-md lg:hidden">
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
                      className="h-full bg-cd-text transition-all duration-300"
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

        {/* Brain Operations */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Memory operations
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="primary" size="default" className="w-full">
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>Add Memory</span>
                </Button>
              </DialogTrigger>
              <DialogContent title="Save & Embed Memory">
                <form onSubmit={handleCreateMemory} className="space-y-3">
                  <div>
                    <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                      Title (optional)
                    </label>
                    <input
                      type="text"
                      value={newMem.title}
                      onChange={(e) =>
                        setNewMem((p) => ({ ...p, title: e.target.value }))
                      }
                      placeholder="Short memory headline…"
                      className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                      Fact, rule, or experience
                    </label>
                    <textarea
                      rows={4}
                      value={newMem.content}
                      onChange={(e) =>
                        setNewMem((p) => ({ ...p, content: e.target.value }))
                      }
                      placeholder="Write a clear memory statement that JARVIS can retrieve and link…"
                      className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                        Category
                      </label>
                      <input
                        type="text"
                        value={newMem.category}
                        onChange={(e) =>
                          setNewMem((p) => ({ ...p, category: e.target.value }))
                        }
                        placeholder="personal"
                        className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                        Entity key
                      </label>
                      <input
                        type="text"
                        value={newMem.entityKey}
                        onChange={(e) =>
                          setNewMem((p) => ({
                            ...p,
                            entityKey: e.target.value,
                          }))
                        }
                        placeholder="project:jarvis"
                        className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between border-t border-cd-line pt-3">
                    <button
                      type="button"
                      onClick={() =>
                        setNewMem((p) => ({ ...p, isPublic: !p.isPublic }))
                      }
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-3xs uppercase transition-colors",
                        newMem.isPublic
                          ? "border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                          : "border-cd-line text-cd-muted hover:text-cd-text",
                      )}
                    >
                      {newMem.isPublic ? (
                        <Eye className="size-3" />
                      ) : (
                        <EyeOff className="size-3" />
                      )}
                      <span>
                        {newMem.isPublic ? "Public-safe" : "Private memory"}
                      </span>
                    </button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="default"
                      disabled={busyAction === "create"}
                    >
                      {busyAction === "create" ? "Embedding…" : "Save & Embed"}
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSyncVault()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
              >
                <RefreshCw
                  className={cn(
                    "size-3",
                    busyAction === "sync" && "animate-spin",
                  )}
                  aria-hidden="true"
                />
                <span>Sync Vault</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCompact()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
              >
                <Sparkles className="size-3" aria-hidden="true" />
                <span>Compact</span>
              </button>
            </div>
          </div>
        </section>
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
        <section className="flex min-h-0 flex-[1.5] flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          {!selectedNodeId ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Knowledge anchors · top hubs
                </span>
                <span className="font-mono text-3xs text-cd-faint">
                  click to trace
                </span>
              </div>
              {topAnchors.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center px-3 text-center">
                  <Link2
                    className="mb-2 size-5 text-cd-faint"
                    aria-hidden="true"
                  />
                  <h2 className="text-sm font-medium text-cd-text">
                    Select any node on the graph
                  </h2>
                  <p className="mt-1 text-xs text-cd-muted">
                    Inspect upstream sources and traverse every link.
                  </p>
                </div>
              ) : (
                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                  {topAnchors.map((anchor) => (
                    <button
                      key={anchor.id}
                      type="button"
                      onClick={() => {
                        void loadNodeDetail(anchor.id);
                        canvasRef.current?.focusNode(anchor.id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-cd-line/70 bg-cd-bg/50 px-2.5 py-2 text-left transition-colors hover:border-cd-text hover:bg-cd-surface-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-3xs text-cd-muted uppercase">
                          {anchor.nodeType} · {anchor.category}
                        </div>
                        <div className="truncate text-xs font-medium text-cd-text">
                          {anchor.label}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-3xs text-cd-faint">
                        {anchor.degree ?? 0} links
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : detailLoading || !nodeDetail ? (
            <div className="flex flex-1 items-center justify-center gap-2 font-mono text-xs text-cd-muted">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              <span>Loading node provenance…</span>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
              {/* Node Header */}
              <div className="border-b border-cd-line pb-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                      {nodeDetail.node.nodeType} · {nodeDetail.node.subType}
                    </span>
                    <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                      {nodeDetail.node.label}
                    </h2>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        canvasRef.current?.focusNode(nodeDetail.node.id)
                      }
                      className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                      title="Focus camera on node"
                      aria-label="Focus camera on node"
                    >
                      <Crosshair className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedNodeId(null);
                        setNodeDetail(null);
                      }}
                      className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                      aria-label="Clear node selection"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted uppercase">
                    {nodeDetail.node.category}
                  </span>
                  {nodeDetail.node.entityKey ? (
                    <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-text-soft">
                      entity:{nodeDetail.node.entityKey}
                    </span>
                  ) : null}
                  {nodeDetail.node.nodeType === "memory" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleTogglePublic(nodeDetail.node)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-3xs uppercase transition-colors",
                          nodeDetail.node.isPublic
                            ? "border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                            : "border-cd-line text-cd-muted hover:text-cd-text",
                        )}
                      >
                        {nodeDetail.node.isPublic ? (
                          <Eye className="size-2.5" />
                        ) : (
                          <EyeOff className="size-2.5" />
                        )}
                        {nodeDetail.node.isPublic ? "public" : "private"}
                      </button>
                      <ConfirmDialog
                        title="Archive memory"
                        description={`Archive "${nodeDetail.node.label}" and unlink it from active recall?`}
                        onConfirm={() =>
                          void handleDeleteMemory(nodeDetail.node)
                        }
                        trigger={
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-bad uppercase hover:border-cd-bad/50"
                          >
                            <Trash2 className="size-2.5" />
                            archive
                          </button>
                        }
                      />
                    </>
                  ) : null}
                </div>

                {nodeDetail.node.content || nodeDetail.node.sublabel ? (
                  <div className="mt-2.5">
                    <div className="mb-1 font-mono text-3xs tracking-label text-cd-muted uppercase">
                      Memory &amp; Information
                    </div>
                    <p className="max-h-36 overflow-y-auto rounded-lg border border-cd-line/70 bg-cd-bg/60 p-2.5 text-xs/relaxed whitespace-pre-wrap text-cd-text-soft">
                      {nodeDetail.node.content || nodeDetail.node.sublabel}
                    </p>
                  </div>
                ) : null}
              </div>

              {/* Memory References (Source Provenance) */}
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                  <FileText className="size-3" aria-hidden="true" />
                  <span>
                    Memory references ({nodeDetail.references.length})
                  </span>
                </div>
                {nodeDetail.references.length === 0 ? (
                  <p className="font-mono text-3xs text-cd-faint">
                    Anchor node (no upstream source reference).
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {nodeDetail.references.map((refItem, idx) => (
                      <div
                        key={`${refItem.pathOrId}-${idx}`}
                        className="rounded-lg border border-cd-line bg-cd-bg/60 p-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-3xs font-semibold text-cd-text uppercase">
                            {refItem.kind} · {refItem.title}
                          </span>
                          {refItem.href ? (
                            <Link
                              href={refItem.href}
                              className="shrink-0 font-mono text-3xs text-cd-muted no-underline hover:text-cd-text"
                            >
                              Open →
                            </Link>
                          ) : null}
                        </div>
                        <p className="mt-1 max-h-24 overflow-y-auto text-xs whitespace-pre-wrap text-cd-muted">
                          {refItem.excerpt}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Linked Nodes (How it is linked) */}
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                  <Link2 className="size-3" aria-hidden="true" />
                  <span>How it is linked ({nodeDetail.links.length})</span>
                </div>
                {groupedLinks.length === 0 ? (
                  <p className="font-mono text-3xs text-cd-faint">
                    No active links on this node.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {groupedLinks.map(([edgeType, items]) => (
                      <div key={edgeType}>
                        <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                          {edgeType.replace(/_/g, " ")} ({items.length})
                        </div>
                        <div className="space-y-1">
                          {items.map((link, idx) => (
                            <button
                              key={`${link.node.id}-${idx}`}
                              type="button"
                              onClick={() => {
                                void loadNodeDetail(link.node.id);
                                canvasRef.current?.focusNode(link.node.id);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg border border-cd-line/70 bg-cd-bg/50 px-2.5 py-1.5 text-left transition-colors hover:border-cd-text hover:bg-cd-surface-2"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-xs font-medium text-cd-text">
                                  {link.direction === "outbound" ? "→ " : "← "}
                                  {link.node.label}
                                </div>
                                <div className="truncate font-mono text-3xs text-cd-muted">
                                  {link.label}
                                </div>
                              </div>
                              <ArrowRight
                                className="size-3 shrink-0 text-cd-faint"
                                aria-hidden="true"
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Brain Telemetry · SSE Trace (matches /today Glass-box Trace) */}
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
      </aside>

      {/* Bottom Center Hybrid RAG Retrieval Dock (matches /today Command Dock) */}
      <div className="pointer-events-none absolute inset-x-3 bottom-4 z-20 flex flex-col items-center gap-2 lg:right-[336px] lg:left-[284px]">
        {selectedNodeId && !ragResult
          ? (() => {
              const activeNode =
                nodeDetail?.node ??
                graph?.nodes.find((n) => n.id === selectedNodeId) ??
                null;
              if (!activeNode) return null;
              const memoryText =
                activeNode.content ||
                activeNode.sublabel ||
                nodeDetail?.references[0]?.excerpt ||
                null;
              return (
                <div className="pointer-events-auto w-full max-w-[580px] rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                        {activeNode.nodeType} · {activeNode.category}
                      </span>
                      <span className="truncate font-semibold text-cd-text">
                        {activeNode.label}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {activeNode.sourceType ? (
                        <span className="font-mono text-3xs text-cd-faint uppercase">
                          {activeNode.sourceType}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedNodeId(null);
                          setNodeDetail(null);
                        }}
                        className="text-cd-muted hover:text-cd-text"
                        aria-label="Close node memory card"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  {detailLoading && !memoryText ? (
                    <div className="flex items-center gap-1.5 py-1 font-mono text-3xs text-cd-muted">
                      <Loader2
                        className="size-3 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Loading node memory…</span>
                    </div>
                  ) : memoryText ? (
                    <p className="max-h-28 overflow-y-auto rounded-lg border border-cd-line/70 bg-cd-bg/65 p-2 leading-relaxed whitespace-pre-wrap text-cd-text-soft">
                      {memoryText}
                    </p>
                  ) : (
                    <p className="font-mono text-3xs text-cd-faint">
                      Anchor node ·{" "}
                      {nodeDetail?.links.length ?? activeNode.degree ?? 0}{" "}
                      linked nodes in inspector.
                    </p>
                  )}
                  {activeNode.tags?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {activeNode.tags.slice(0, 6).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })()
          : null}

        {ragResult ? (
          <div className="pointer-events-auto w-full max-w-[580px] rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Hybrid RAG · {ragResult.results.length} matches for “
                {ragResult.query}”
              </span>
              <button
                type="button"
                onClick={() => setRagResult(null)}
                className="text-cd-muted hover:text-cd-text"
                aria-label="Dismiss RAG results"
              >
                <X className="size-3.5" />
              </button>
            </div>
            {ragResult.results.length === 0 ? (
              <p className="py-1 font-mono text-3xs text-cd-faint">
                No matching chunks above cosine floor.
              </p>
            ) : (
              <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {ragResult.results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      void loadNodeDetail(r.nodeId);
                      canvasRef.current?.focusNode(r.nodeId);
                      setMobilePane("inspect");
                    }}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                      selectedNodeId === r.nodeId
                        ? "border-cd-ok bg-cd-ok/15"
                        : "border-cd-line bg-cd-bg/60 hover:border-cd-text",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-cd-text">
                        {r.title || r.category}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-cd-ok">
                        {r.score.toFixed(2)}
                      </span>
                    </div>
                    <span className="line-clamp-1 font-mono text-3xs text-cd-muted">
                      {r.content}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        <div className="pointer-events-auto flex flex-wrap justify-center gap-1.5">
          {QUICK_RECALLS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handleRetrieve(q)}
              className="rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md transition-colors hover:border-cd-text"
            >
              {q.length > 28 ? `${q.slice(0, 26)}…` : q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRetrieve(ragQuery);
          }}
          className="pointer-events-auto flex w-full max-w-[580px] gap-2"
        >
          <input
            type="text"
            value={ragQuery}
            onChange={(e) => setRagQuery(e.target.value)}
            placeholder="Recall Brain memory… e.g. what projects use FastAPI?"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-surface/85 px-3.5 py-2.5 font-mono text-xs text-cd-text backdrop-blur-md outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <button
            type="submit"
            disabled={ragLoading || !ragQuery.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:opacity-50"
          >
            {ragLoading ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="size-3.5" aria-hidden="true" />
            )}
            <span>Recall</span>
          </button>
        </form>
      </div>
    </div>
  );
}
