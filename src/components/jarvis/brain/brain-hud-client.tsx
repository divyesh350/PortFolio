/**
 * @file brain-hud-client.tsx
 * @description Spatial Brain Knowledge Graph HUD showing every memory node,
 *              provenance references, typed links, and live Hybrid RAG retrieval.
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
  Eye,
  EyeOff,
  FileText,
  Link2,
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
} from "@/components/jarvis/brain/brain-graph-canvas";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import type {
  BrainEdgeDto,
  BrainGraphDto,
  BrainNodeDetailDto,
  BrainNodeDto,
  BrainRetrieveResultDto,
} from "@/components/jarvis/types";
import { cn } from "@/lib/cn";

const NODE_TYPES: Array<{ id: BrainNodeDto["nodeType"]; label: string }> = [
  { id: "memory", label: "Memories" },
  { id: "note", label: "Obsidian Notes" },
  { id: "source", label: "Sources (Resume/Artifacts)" },
  { id: "life", label: "Life OS (Goals/Projects)" },
  { id: "hub", label: "Tags & Entities" },
  { id: "ghost", label: "Unresolved Links" },
];

const EDGE_TYPES: Array<{ id: BrainEdgeDto["edgeType"]; label: string }> = [
  { id: "sourced_from", label: "Sourced From" },
  { id: "wikilink", label: "Wikilinks" },
  { id: "semantic_similarity", label: "Semantic >=74%" },
  { id: "shared_entity", label: "Shared Entity" },
  { id: "tagged_with", label: "Shared Tag" },
  { id: "life_hierarchy", label: "Life Hierarchy" },
  { id: "supersedes", label: "Supersedes History" },
];

export function BrainHudClient() {
  const [graph, setGraph] = useState<BrainGraphDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [includeHistory, setIncludeHistory] = useState(false);
  const [publicOnly, setPublicOnly] = useState(false);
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

  const [showAddForm, setShowAddForm] = useState(false);
  const [newMem, setNewMem] = useState({
    title: "",
    content: "",
    category: "personal",
    kind: "fact",
    entityKey: "",
    isPublic: false,
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"graph" | "filters" | "inspect">(
    "graph",
  );

  const canvasRef = useRef<BrainGraphHandle | null>(null);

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

  const handleRetrieve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ragQuery.trim() || ragLoading) return;
    setRagLoading(true);
    try {
      const res = await fetch("/api/brain/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: ragQuery.trim(),
          topK: 6,
          publicOnly,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as BrainRetrieveResultDto;
        setRagResult(data);
        const firstMatch = data.matchedNodeIds[0];
        if (firstMatch) {
          void loadNodeDetail(firstMatch);
          canvasRef.current?.focusNode(firstMatch);
        }
      }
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
        setShowAddForm(false);
        setNewMem({
          title: "",
          content: "",
          category: "personal",
          kind: "fact",
          entityKey: "",
          isPublic: false,
        });
        await fetchGraph();
        void loadNodeDetail(created.nodeId);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePublic = async (node: BrainNodeDto) => {
    if (node.nodeType !== "memory") return;
    await fetch(`/api/brain/memories/${encodeURIComponent(node.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPublic: !node.isPublic }),
    });
    await fetchGraph();
    void loadNodeDetail(node.id);
  };

  const handleDeleteMemory = async (node: BrainNodeDto) => {
    if (node.nodeType !== "memory") return;
    await fetch(`/api/brain/memories/${encodeURIComponent(node.id)}`, {
      method: "DELETE",
    });
    setSelectedNodeId(null);
    setNodeDetail(null);
    await fetchGraph();
  };

  const handleSyncVault = async () => {
    setBusyAction("sync");
    try {
      await fetch("/api/obsidian/sync", { method: "POST" });
      await fetchGraph();
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompact = async () => {
    setBusyAction("compact");
    try {
      await fetch("/api/brain/compact", { method: "POST" });
      await fetchGraph();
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

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-cd-bg text-cd-text">
      <BrainGraphCanvas
        ref={canvasRef}
        nodes={filteredData.nodes}
        edges={filteredData.edges}
        selectedNodeId={selectedNodeId}
        highlightedNodeIds={highlightedIds}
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

      {/* Top Center Header */}
      <header className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 lg:right-[360px] lg:left-[284px]">
        <JarvisHudNav compact />
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-[0.16em] text-cd-text uppercase">
            BRAIN
          </h1>
          <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Memory nodes · provenance references &amp; link topology
          </p>
          <div className="pointer-events-auto mt-1.5 inline-flex items-center gap-2 rounded-full border border-cd-line bg-cd-surface/80 px-3 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md">
            <span>
              {loading
                ? "Loading graph…"
                : `${filteredData.nodes.length} nodes · ${filteredData.edges.length} links`}
            </span>
            <button
              type="button"
              onClick={() => canvasRef.current?.resetView()}
              className="border-l border-cd-line pl-2 text-cd-muted hover:text-cd-text"
              title="Reset zoom"
            >
              <Compass className="inline size-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mobile pane switcher */}
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-cd-line bg-cd-surface/85 p-1 backdrop-blur-md lg:hidden">
          {(
            [
              ["graph", "Graph"],
              ["filters", "Filters"],
              ["inspect", "References & Links"],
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

      {/* Left Rail: Filters, Layers & Actions */}
      <aside
        className={cn(
          "absolute inset-y-4 left-4 z-20 w-[264px] flex-col gap-2.5 overflow-y-auto",
          mobilePane === "filters"
            ? "top-36 right-4 bottom-4 flex w-auto lg:inset-y-4 lg:right-auto lg:w-[264px]"
            : "hidden lg:flex",
        )}
      >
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
              className="w-full rounded-lg border border-cd-line bg-cd-bg/70 py-1.5 pr-2.5 pl-8 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
            />
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
            <label className="flex cursor-pointer items-center gap-1.5 text-cd-muted">
              <input
                type="checkbox"
                checked={publicOnly}
                onChange={(e) => setPublicOnly(e.target.checked)}
                className="accent-white"
              />
              <span className="font-mono text-3xs uppercase">Public only</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-cd-muted">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(e) => setIncludeHistory(e.target.checked)}
                className="accent-white"
              />
              <span className="font-mono text-3xs uppercase">History</span>
            </label>
          </div>
        </section>

        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Node layers
          </div>
          <div className="space-y-1">
            {NODE_TYPES.map((nt) => {
              const on = enabledNodeTypes.has(nt.id);
              return (
                <button
                  key={nt.id}
                  type="button"
                  onClick={() => toggleSet(setEnabledNodeTypes, nt.id)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md border px-2 py-1 text-left font-mono text-3xs uppercase transition-colors",
                    on
                      ? "border-cd-line-strong bg-cd-surface-2 text-cd-text"
                      : "border-transparent text-cd-faint hover:text-cd-muted",
                  )}
                >
                  <span>{nt.label}</span>
                  <span>{on ? "on" : "off"}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Link relationships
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
                      ? "border-cd-line-strong bg-cd-surface-2 text-cd-text"
                      : "border-transparent text-cd-faint hover:text-cd-muted",
                  )}
                >
                  <span>{et.label}</span>
                  <span className="text-cd-muted">{count}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Actions
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <button
              type="button"
              onClick={() => setShowAddForm((p) => !p)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cd-btn-bg px-3 py-1.5 text-xs font-semibold text-cd-btn-ink hover:bg-cd-btn-bg-hover"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add Memory</span>
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSyncVault()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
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
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
              >
                <Sparkles className="size-3" aria-hidden="true" />
                <span>Compact</span>
              </button>
            </div>
          </div>

          {showAddForm ? (
            <form
              onSubmit={handleCreateMemory}
              className="mt-3 space-y-2 border-t border-cd-line pt-3"
            >
              <input
                type="text"
                value={newMem.title}
                onChange={(e) =>
                  setNewMem((p) => ({ ...p, title: e.target.value }))
                }
                placeholder="Title (optional)"
                className="w-full rounded-sm border border-cd-line bg-cd-bg/80 px-2 py-1 text-xs text-cd-text outline-none"
              />
              <textarea
                rows={3}
                value={newMem.content}
                onChange={(e) =>
                  setNewMem((p) => ({ ...p, content: e.target.value }))
                }
                placeholder="Memory fact, preference, or rule…"
                className="w-full rounded-sm border border-cd-line bg-cd-bg/80 px-2 py-1 text-xs text-cd-text outline-none"
                required
              />
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={newMem.category}
                  onChange={(e) =>
                    setNewMem((p) => ({ ...p, category: e.target.value }))
                  }
                  placeholder="category"
                  className="rounded-sm border border-cd-line bg-cd-bg/80 px-2 py-1 font-mono text-3xs text-cd-text outline-none"
                />
                <input
                  type="text"
                  value={newMem.entityKey}
                  onChange={(e) =>
                    setNewMem((p) => ({ ...p, entityKey: e.target.value }))
                  }
                  placeholder="entityKey"
                  className="rounded-sm border border-cd-line bg-cd-bg/80 px-2 py-1 font-mono text-3xs text-cd-text outline-none"
                />
              </div>
              <label className="flex items-center gap-1.5 font-mono text-3xs text-cd-muted uppercase">
                <input
                  type="checkbox"
                  checked={newMem.isPublic}
                  onChange={(e) =>
                    setNewMem((p) => ({ ...p, isPublic: e.target.checked }))
                  }
                />
                <span>Public-safe (Recruiter AI)</span>
              </label>
              <button
                type="submit"
                disabled={busyAction === "create"}
                className="w-full rounded-sm bg-cd-btn-bg py-1.5 text-xs font-semibold text-cd-btn-ink"
              >
                Save &amp; Embed
              </button>
            </form>
          ) : null}
        </section>
      </aside>

      {/* Right Rail: Node References, Link Explorer & Hybrid Retrieval Studio */}
      <aside
        className={cn(
          "absolute inset-y-4 right-4 z-20 w-[340px] flex-col gap-2.5 overflow-hidden",
          mobilePane === "inspect"
            ? "top-36 bottom-4 left-4 flex w-auto lg:inset-y-4 lg:left-auto lg:w-[340px]"
            : "hidden lg:flex",
        )}
      >
        {/* Hybrid RAG Retrieval Studio */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Retrieval studio · Hybrid RAG
            </span>
            {ragResult ? (
              <button
                type="button"
                onClick={() => setRagResult(null)}
                className="font-mono text-3xs text-cd-faint hover:text-cd-text"
              >
                Clear
              </button>
            ) : null}
          </div>
          <form onSubmit={handleRetrieve} className="flex gap-1.5">
            <input
              type="text"
              value={ragQuery}
              onChange={(e) => setRagQuery(e.target.value)}
              placeholder="Test query to highlight linked memories…"
              className="min-w-0 flex-1 rounded-lg border border-cd-line bg-cd-bg/70 px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
            />
            <button
              type="submit"
              disabled={ragLoading || !ragQuery.trim()}
              className="rounded-lg bg-cd-btn-bg px-3 py-1.5 text-xs font-semibold text-cd-btn-ink disabled:opacity-50"
            >
              {ragLoading ? "…" : "Run"}
            </button>
          </form>
          {ragResult ? (
            <div className="mt-2 max-h-28 space-y-1 overflow-y-auto">
              {ragResult.results.length === 0 ? (
                <p className="font-mono text-3xs text-cd-faint">
                  No matching chunks above cosine floor.
                </p>
              ) : (
                ragResult.results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      void loadNodeDetail(r.nodeId);
                      canvasRef.current?.focusNode(r.nodeId);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-sm border border-cd-ok/35 bg-cd-ok/10 px-2 py-1 text-left text-xs hover:bg-cd-ok/20"
                  >
                    <span className="truncate text-cd-text">
                      {r.title || r.category}
                    </span>
                    <span className="shrink-0 font-mono text-3xs text-cd-ok">
                      {r.score.toFixed(2)}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </section>

        {/* Selected Node + Memory References + Linked Neighbors */}
        <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          {!selectedNodeId ? (
            <div className="flex flex-1 flex-col items-center justify-center px-4 text-center">
              <Link2 className="mb-2 size-6 text-cd-faint" aria-hidden="true" />
              <h2 className="text-sm font-medium text-cd-text">
                Select any node on the Brain graph
              </h2>
              <p className="mt-1 text-xs text-cd-muted">
                Inspect where each memory came from (Obsidian note, resume, or
                chat reference) and traverse every inbound &amp; outbound link.
              </p>
            </div>
          ) : detailLoading || !nodeDetail ? (
            <div className="flex flex-1 items-center justify-center font-mono text-xs text-cd-muted">
              Loading node references…
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
              {/* Node Header */}
              <div className="border-b border-cd-line pb-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                      {nodeDetail.node.nodeType} · {nodeDetail.node.subType}
                    </span>
                    <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                      {nodeDetail.node.label}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(null);
                      setNodeDetail(null);
                    }}
                    className="text-cd-muted hover:text-cd-text"
                    aria-label="Clear node selection"
                  >
                    <X className="size-4" />
                  </button>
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
                          "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-3xs uppercase",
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
                      <button
                        type="button"
                        onClick={() => void handleDeleteMemory(nodeDetail.node)}
                        className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-bad uppercase hover:border-cd-bad/50"
                      >
                        <Trash2 className="size-2.5" />
                        archive
                      </button>
                    </>
                  ) : null}
                </div>

                {nodeDetail.node.content ? (
                  <p className="mt-2 max-h-28 overflow-y-auto rounded-lg border border-cd-line/70 bg-cd-bg/60 p-2 text-xs whitespace-pre-wrap text-cd-text-soft">
                    {nodeDetail.node.content}
                  </p>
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
      </aside>
    </div>
  );
}
