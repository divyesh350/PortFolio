import {
  type BrainGraphHandle,
  type OrbitClusterItem,
} from "@/components/jarvis/brain/brain-graph-canvas";
import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type {
  BrainGraphDto,
  BrainNodeDetailDto,
  BrainNodeDto,
  BrainRetrieveResultDto,
} from "@/components/jarvis/types";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EDGE_TYPES, NODE_TYPES } from "./brain-model";

export function useBrainWorkspace() {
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

  return {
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
    ragLoading,
    busyAction,
    activeRuns,
    connected,
    statusText,
    statusBanner,
    setStatusBanner,
    mobilePane,
    graph,
    nodeTypeCounts,
    totalGraphNodes,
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
    addDialogOpen,
    setAddDialogOpen,
    handleCreateMemory,
    newMem,
    setNewMem,
    handleSyncVault,
    handleCompact,
    topAnchors,
    detailLoading,
    nodeDetail,
    handleTogglePublic,
    handleDeleteMemory,
    groupedLinks,
    brainEvents,
    ragResult,
    setRagResult,
    handleRetrieve,
    ragQuery,
    setRagQuery,
  };
}
export type BrainWorkspace = ReturnType<typeof useBrainWorkspace>;
