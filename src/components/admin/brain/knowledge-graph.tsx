/**
 * @file knowledge-graph.tsx
 * @description Interactive force-directed physics knowledge graph for /admin/brain using
 *              d3-force, d3-zoom, d3-drag, and d3-selection. Connects active Persona core,
 *              domain clusters, KnowledgeEmbedding chunks, Goals, Habits, Learned Rules,
 *              and Delivery Channels with collision avoidance, 1-hop neighbor illumination,
 *              drag-to-pin, and zoom/pan controls.
 *
 * @responsibilities
 * - Build deterministic graph topology from active Persona, Memories, Goals, Habits, and Rules.
 * - Run d3-force simulation (`forceLink`, `forceManyBody`, `forceCenter`, `forceCollide`) to prevent label overlap.
 * - Support pan + mouse-wheel zoom (`d3-zoom`), drag pinning (`d3-drag`), double-click unpin, and bottom-right controls.
 * - Illuminate 1-hop neighbors on hover while dimming unrelated nodes to 15% opacity.
 *
 * @dependencies
 * - react: useEffect, useMemo, useRef, useState
 * - d3-force, d3-zoom, d3-drag, d3-selection
 * - src/server/jarvis/memory-repository.ts: KnowledgeMemoryItem
 * - src/server/jarvis/persona-repository.ts: PersonaConfigItem
 * - src/server/jarvis/profile-repository.ts: UserProfileSnapshot
 * - src/components/admin/brain/knowledge-uploader.tsx: BrainPersonaRuleEntry
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { drag } from "d3-drag";
import { useAssistantName } from "@/context/assistant-name-context";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";
import type { BrainPersonaRuleEntry } from "./knowledge-uploader";

export const MEMORY_CATEGORIES = [
  "career",
  "finance",
  "habit",
  "venture",
  "personal",
] as const;

export type GraphLegendGroup =
  | "persona"
  | "goal"
  | "habit"
  | "memory"
  | "career_finance"
  | "routine"
  | "rule"
  | "channel";

export type SelectedGraphNode =
  | { kind: "persona" }
  | { kind: "category"; category: string }
  | { kind: "memory"; memory: KnowledgeMemoryItem }
  | { kind: "goals"; goalId?: string }
  | { kind: "habits"; habitId?: string }
  | { kind: "rule"; rule: BrainPersonaRuleEntry }
  | { kind: "channel"; channelName: string };

interface KnowledgeGraphProps {
  activePersona: PersonaConfigItem;
  memories: KnowledgeMemoryItem[];
  profile: UserProfileSnapshot;
  rules?: BrainPersonaRuleEntry[];
  searchQuery: string;
  selectedKey: string | null;
  onSelectNode: (key: string, target: SelectedGraphNode) => void;
}

interface InnerHub {
  key: string;
  label: string;
  groupType: GraphLegendGroup;
  items: Array<{
    key: string;
    label: string;
    fullLabel: string;
    groupType: GraphLegendGroup;
    target: SelectedGraphNode;
    isPublic?: boolean;
  }>;
  selectTarget: SelectedGraphNode;
}

interface ForceNode extends SimulationNodeDatum {
  id: string;
  label: string;
  fullLabel: string;
  tier: "core" | "hub" | "leaf";
  groupType: GraphLegendGroup;
  radius: number;
  pinned?: boolean;
  isPublic?: boolean;
  target: SelectedGraphNode;
}

interface ForceEdge extends SimulationLinkDatum<ForceNode> {
  id: string;
  distance: number;
}

const MAX_OUTER_NODES = 42;
const VIEW_WIDTH = 1040;
const VIEW_HEIGHT = 640;

const GROUP_COLOR_MAP: Record<
  GraphLegendGroup,
  { fill: string; stroke: string; text: string }
> = {
  persona: {
    fill: "var(--kg-persona-fill)",
    stroke: "var(--kg-persona-stroke)",
    text: "var(--kg-persona-text)",
  },
  goal: {
    fill: "var(--kg-goal-fill)",
    stroke: "var(--kg-goal-stroke)",
    text: "var(--kg-goal-text)",
  },
  habit: {
    fill: "var(--kg-habit-fill)",
    stroke: "var(--kg-habit-stroke)",
    text: "var(--kg-habit-text)",
  },
  memory: {
    fill: "var(--kg-memory-fill)",
    stroke: "var(--kg-memory-stroke)",
    text: "var(--kg-memory-text)",
  },
  career_finance: {
    fill: "var(--kg-career-fill)",
    stroke: "var(--kg-career-stroke)",
    text: "var(--kg-career-text)",
  },
  routine: {
    fill: "var(--kg-routine-fill)",
    stroke: "var(--kg-routine-stroke)",
    text: "var(--kg-routine-text)",
  },
  rule: {
    fill: "var(--kg-rule-fill)",
    stroke: "var(--kg-rule-stroke)",
    text: "var(--kg-rule-text)",
  },
  channel: {
    fill: "var(--kg-channel-fill)",
    stroke: "var(--kg-channel-stroke)",
    text: "var(--kg-channel-text)",
  },
};

function truncateLabel(text: string, max = 18): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

export function buildKnowledgeGraphData(
  memories: KnowledgeMemoryItem[],
  profile: UserProfileSnapshot,
  searchQuery: string,
  rules: BrainPersonaRuleEntry[] = [],
) {
  const cleanQ = searchQuery.trim().toLowerCase();
  const activeMemories = memories.filter((m) => m.isActive);
  const filteredMemories = cleanQ
    ? activeMemories.filter(
        (m) =>
          m.content.toLowerCase().includes(cleanQ) ||
          m.category.toLowerCase().includes(cleanQ),
      )
    : activeMemories;

  const groupedMemories = new Map<string, KnowledgeMemoryItem[]>();
  for (const cat of MEMORY_CATEGORIES) {
    groupedMemories.set(cat, []);
  }
  for (const mem of filteredMemories) {
    const cat = MEMORY_CATEGORIES.includes(
      mem.category as (typeof MEMORY_CATEGORIES)[number],
    )
      ? mem.category
      : "personal";
    groupedMemories.get(cat)!.push(mem);
  }

  const perHubCap = Math.max(
    4,
    Math.floor(MAX_OUTER_NODES / Math.max(1, MEMORY_CATEGORIES.length + 3)),
  );

  const hubs: InnerHub[] = [];

  for (const cat of MEMORY_CATEGORIES) {
    const list = groupedMemories.get(cat) ?? [];
    if (cleanQ && list.length === 0) continue;
    const groupType: GraphLegendGroup =
      cat === "career" || cat === "finance" ? "career_finance" : "memory";
    hubs.push({
      key: `hub:cat:${cat}`,
      label: cat.toUpperCase(),
      groupType,
      selectTarget: { kind: "category", category: cat },
      items: list.slice(0, perHubCap).map((m) => ({
        key: `mem:${m.id}`,
        label: truncateLabel(m.content, 19),
        fullLabel: m.content,
        groupType,
        target: { kind: "memory", memory: m },
        isPublic: (m as unknown as { isPublic?: boolean }).isPublic,
      })),
    });
  }

  const matchingGoals = cleanQ
    ? profile.goals.filter((g) => g.title.toLowerCase().includes(cleanQ))
    : profile.goals;
  if (!cleanQ || matchingGoals.length > 0) {
    hubs.push({
      key: "hub:goals",
      label: "GOALS",
      groupType: "goal",
      selectTarget: { kind: "goals" },
      items: matchingGoals.slice(0, perHubCap).map((g) => ({
        key: `goal:${g.id}`,
        label: truncateLabel(g.title, 19),
        fullLabel: g.title,
        groupType: "goal",
        target: { kind: "goals", goalId: g.id },
      })),
    });
  }

  const matchingHabits = cleanQ
    ? profile.habits.filter((h) => h.name.toLowerCase().includes(cleanQ))
    : profile.habits;
  if (!cleanQ || matchingHabits.length > 0) {
    hubs.push({
      key: "hub:habits",
      label: "HABITS",
      groupType: "habit",
      selectTarget: { kind: "habits" },
      items: matchingHabits.slice(0, perHubCap).map((h) => ({
        key: `habit:${h.id}`,
        label: truncateLabel(h.name, 19),
        fullLabel: h.name,
        groupType: "habit",
        target: { kind: "habits", habitId: h.id },
      })),
    });
  }

  const activeRules = rules.filter((r) => r.isActive);
  const matchingRules = cleanQ
    ? activeRules.filter(
        (r) =>
          r.ruleText.toLowerCase().includes(cleanQ) ||
          r.scope.toLowerCase().includes(cleanQ),
      )
    : activeRules;
  if (!cleanQ || matchingRules.length > 0) {
    hubs.push({
      key: "hub:rules",
      label: `RULES (${activeRules.length})`,
      groupType: "rule",
      selectTarget: { kind: "persona" },
      items: matchingRules.slice(0, perHubCap).map((r) => ({
        key: `rule:${r.id}`,
        label: truncateLabel(r.ruleText, 19),
        fullLabel: `[${r.scope}] ${r.ruleText}`,
        groupType: "rule",
        target: { kind: "rule", rule: r },
      })),
    });
  }

  if (!cleanQ && profile.scheduleWindows.length > 0) {
    hubs.push({
      key: "hub:routines",
      label: "ROUTINES",
      groupType: "routine",
      selectTarget: { kind: "habits" },
      items: profile.scheduleWindows.slice(0, 4).map((w) => ({
        key: `win:${w.id}`,
        label: truncateLabel(w.name, 18),
        fullLabel: `${w.name} (${w.startTime} IST)`,
        groupType: "routine",
        target: { kind: "habits" },
      })),
    });
  }

  if (!cleanQ) {
    hubs.push({
      key: "hub:channels",
      label: "CHANNELS",
      groupType: "channel",
      selectTarget: { kind: "channel", channelName: "Multi-Surface" },
      items: ["Telegram", "Voice Call", "Recruiter AI"].map((ch) => ({
        key: `chan:${ch}`,
        label: ch,
        fullLabel: `Active Dispatch Surface: ${ch}`,
        groupType: "channel",
        target: { kind: "channel", channelName: ch },
      })),
    });
  }

  const leafCount = hubs.reduce((acc, h) => acc + h.items.length, 0);
  const totalNodes = 1 + hubs.length + leafCount;
  return { hubs, totalNodes };
}

export function KnowledgeGraph({
  activePersona,
  memories,
  profile,
  rules = [],
  searchQuery,
  selectedKey,
  onSelectNode,
}: KnowledgeGraphProps) {
  const { assistantName } = useAssistantName();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomLayerRef = useRef<SVGGElement | null>(null);
  const zoomBehaviorRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(
    null,
  );
  const simulationRef = useRef<Simulation<ForceNode, ForceEdge> | null>(null);
  const onSelectRef = useRef(onSelectNode);
  useEffect(() => {
    onSelectRef.current = onSelectNode;
  }, [onSelectNode]);

  const [zoomScale, setZoomScale] = useState(1);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [nodesRender, setNodesRender] = useState<ForceNode[]>([]);
  const [edgesRender, setEdgesRender] = useState<ForceEdge[]>([]);
  const nodesMapRef = useRef<
    Map<
      string,
      {
        x?: number;
        y?: number;
        fx?: number | null;
        fy?: number | null;
      }
    >
  >(new Map());

  const { hubs } = useMemo(
    () => buildKnowledgeGraphData(memories, profile, searchQuery, rules),
    [memories, profile, searchQuery, rules],
  );

  const topology = useMemo(() => {
    const nodes: ForceNode[] = [];
    const links: ForceEdge[] = [];

    const coreId = "core:persona";
    nodes.push({
      id: coreId,
      label: `${assistantName} v${activePersona.version}`,
      fullLabel: `Active Persona v${activePersona.version}: ${activePersona.changeSummary || "Core System Prompt"}`,
      tier: "core",
      groupType: "persona",
      radius: 30,
      x: VIEW_WIDTH / 2,
      y: VIEW_HEIGHT / 2,
      fx: null,
      fy: null,
      target: { kind: "persona" },
    });

    const totalHubs = Math.max(1, hubs.length);
    hubs.forEach((hub, hIdx) => {
      const angle = (hIdx / totalHubs) * Math.PI * 2 - Math.PI / 2;
      nodes.push({
        id: hub.key,
        label: hub.label,
        fullLabel: `${hub.label} cluster (${hub.items.length} visible)`,
        tier: "hub",
        groupType: hub.groupType,
        radius: 20,
        x: VIEW_WIDTH / 2 + Math.cos(angle) * 145,
        y: VIEW_HEIGHT / 2 + Math.sin(angle) * 145,
        fx: null,
        fy: null,
        target: hub.selectTarget,
      });

      links.push({
        id: `${coreId}->${hub.key}`,
        source: coreId,
        target: hub.key,
        distance: 135,
      });

      const countItems = Math.max(1, hub.items.length);
      hub.items.forEach((item, iIdx) => {
        const subAngle = angle + (iIdx - (countItems - 1) / 2) * 0.42;
        nodes.push({
          id: item.key,
          label: item.label,
          fullLabel: item.fullLabel,
          tier: "leaf",
          groupType: item.groupType,
          radius: 11,
          x: VIEW_WIDTH / 2 + Math.cos(subAngle) * 265,
          y: VIEW_HEIGHT / 2 + Math.sin(subAngle) * 265,
          fx: null,
          fy: null,
          pinned: false,
          isPublic: item.isPublic,
          target: item.target,
        });

        links.push({
          id: `${hub.key}->${item.key}`,
          source: hub.key,
          target: item.key,
          distance: 96,
        });
      });
    });

    return { nodes, links };
  }, [activePersona, assistantName, hubs]);

  // Adjacency map for instant 1-hop hover illumination
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const link of topology.links) {
      const s =
        typeof link.source === "string"
          ? link.source
          : (link.source as ForceNode).id;
      const t =
        typeof link.target === "string"
          ? link.target
          : (link.target as ForceNode).id;
      if (!map.has(s)) map.set(s, new Set());
      if (!map.has(t)) map.set(t, new Set());
      map.get(s)!.add(t);
      map.get(t)!.add(s);
    }
    return map;
  }, [topology]);

  // Setup D3 Zoom once on SVG mount
  useEffect(() => {
    const svgEl = svgRef.current;
    const zoomLayerEl = zoomLayerRef.current;
    if (!svgEl || !zoomLayerEl) return;

    const zoomBeh = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.35, 3.0])
      .on("zoom", (event) => {
        select(zoomLayerEl).attr("transform", event.transform.toString());
        setZoomScale(Number(event.transform.k.toFixed(2)));
      });

    zoomBehaviorRef.current = zoomBeh;
    const sel = select(svgEl);
    sel.call(zoomBeh);
    sel.on("dblclick.zoom", null); // Reserve double-click for node unpinning

    return () => {
      sel.on(".zoom", null);
    };
  }, []);

  // Run D3 Force Simulation whenever graph topology changes
  useEffect(() => {
    const nodesCopy = topology.nodes.map((n) => {
      const saved = nodesMapRef.current.get(n.id);
      return {
        ...n,
        x: saved?.x ?? n.x,
        y: saved?.y ?? n.y,
        fx: saved?.fx ?? n.fx,
        fy: saved?.fy ?? n.fy,
        pinned: Boolean((saved?.fx ?? n.fx) != null),
      };
    });
    const linksCopy = topology.links.map((l) => ({ ...l }));

    const sim = forceSimulation<ForceNode>(nodesCopy)
      .force(
        "link",
        forceLink<ForceNode, ForceEdge>(linksCopy)
          .id((d) => d.id)
          .distance((l) => l.distance)
          .strength(0.75),
      )
      .force(
        "charge",
        forceManyBody<ForceNode>().strength((n) =>
          n.tier === "core" ? -480 : n.tier === "hub" ? -310 : -180,
        ),
      )
      .force("center", forceCenter(VIEW_WIDTH / 2, VIEW_HEIGHT / 2))
      .force(
        "collide",
        forceCollide<ForceNode>()
          .radius((n) => (n.tier === "core" ? 56 : n.tier === "hub" ? 44 : 36))
          .iterations(3),
      )
      .alphaDecay(0.032);

    simulationRef.current = sim;

    sim.on("tick", () => {
      for (const n of nodesCopy) {
        nodesMapRef.current.set(n.id, {
          x: n.x,
          y: n.y,
          fx: n.fx,
          fy: n.fy,
        });
      }
      setNodesRender([...nodesCopy]);
      setEdgesRender([...linksCopy]);
    });

    return () => {
      sim.stop();
    };
  }, [topology]);

  // Attach d3-drag on rendered node elements
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const dragBehavior = drag<SVGGElement, unknown>()
      .on("start", function (event) {
        const nodeId = this.getAttribute("data-node-id");
        if (!nodeId || !simulationRef.current) return;
        const simNode = simulationRef.current
          .nodes()
          .find((n) => n.id === nodeId);
        if (!simNode) return;
        if (!event.active) simulationRef.current.alphaTarget(0.28).restart();
        simNode.fx = simNode.x;
        simNode.fy = simNode.y;
        setHoveredId(nodeId);
      })
      .on("drag", function (event) {
        const nodeId = this.getAttribute("data-node-id");
        if (!nodeId || !simulationRef.current) return;
        const simNode = simulationRef.current
          .nodes()
          .find((n) => n.id === nodeId);
        if (!simNode) return;
        simNode.fx = event.x;
        simNode.fy = event.y;
        simNode.pinned = true;
      })
      .on("end", function (event) {
        const nodeId = this.getAttribute("data-node-id");
        if (!nodeId || !simulationRef.current) return;
        if (!event.active) simulationRef.current.alphaTarget(0);
      });

    const nodeGroups = select(svgEl).selectAll<SVGGElement, unknown>(
      "g[data-node-id]",
    );
    nodeGroups.call(dragBehavior);

    return () => {
      nodeGroups.on(".drag", null);
    };
  }, [nodesRender.length]);

  function handleZoomBy(factor: number) {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    select(svgRef.current).call(zoomBehaviorRef.current.scaleBy, factor);
  }

  function handleZoomSlider(nextScale: number) {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    select(svgRef.current).call(zoomBehaviorRef.current.scaleTo, nextScale);
  }

  function handleResetView() {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    select(svgRef.current).call(
      zoomBehaviorRef.current.transform,
      zoomIdentity,
    );
  }

  function handleUnpinAll() {
    if (!simulationRef.current) return;
    for (const n of simulationRef.current.nodes()) {
      n.fx = null;
      n.fy = null;
      n.pinned = false;
      nodesMapRef.current.set(n.id, { x: n.x, y: n.y, fx: null, fy: null });
    }
    simulationRef.current.alpha(0.45).restart();
  }

  function handleDoubleClickNode(nodeId: string) {
    if (!simulationRef.current) return;
    const target = simulationRef.current.nodes().find((n) => n.id === nodeId);
    if (!target) return;
    target.fx = null;
    target.fy = null;
    target.pinned = false;
    nodesMapRef.current.set(target.id, {
      x: target.x,
      y: target.y,
      fx: null,
      fy: null,
    });
    simulationRef.current.alpha(0.3).restart();
  }

  const activeHoverNeighbors = hoveredId ? adjacency.get(hoveredId) : null;

  return (
    <div className="kg-canvas-shell relative h-135 w-full overflow-hidden rounded-xl border border-line sm:h-155">
      {/* Subtle Blueprint Grid */}
      <div className="kg-blueprint-grid pointer-events-none absolute inset-0 opacity-20" />

      {/* Top-Left Translucent Hint Pill */}
      <div className="pointer-events-none absolute top-3 left-3 z-10 rounded-full border border-line/80 bg-bg/80 px-3 py-1 font-mono text-3xs text-mute backdrop-blur-sm">
        Drag node · Scroll zoom · Hover links · Double-click unpin · Click
        inspect
      </div>

      {/* Interactive Physics SVG Canvas */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        className="size-full cursor-grab select-none active:cursor-grabbing"
        role="img"
        aria-label={`${assistantName} interactive force-directed knowledge graph`}
      >
        <g ref={zoomLayerRef}>
          {/* Edges */}
          <g>
            {edgesRender.map((edge) => {
              const src = edge.source as ForceNode;
              const dst = edge.target as ForceNode;
              if (
                src.x == null ||
                src.y == null ||
                dst.x == null ||
                dst.y == null
              ) {
                return null;
              }
              const isConnectedHover =
                hoveredId != null &&
                (src.id === hoveredId || dst.id === hoveredId);
              const opacity = hoveredId
                ? isConnectedHover
                  ? 0.9
                  : 0.15
                : 0.32;

              return (
                <line
                  key={edge.id}
                  x1={src.x}
                  y1={src.y}
                  x2={dst.x}
                  y2={dst.y}
                  stroke={
                    isConnectedHover
                      ? "var(--kg-edge-active)"
                      : "var(--kg-edge-idle)"
                  }
                  strokeWidth={isConnectedHover ? 2 : 1.1}
                  strokeOpacity={opacity}
                />
              );
            })}
          </g>

          {/* Nodes */}
          <g>
            {nodesRender.map((node) => {
              if (node.x == null || node.y == null) return null;
              const style = GROUP_COLOR_MAP[node.groupType];
              const isSelected = selectedKey === node.id;
              const isConnected =
                !hoveredId ||
                hoveredId === node.id ||
                Boolean(activeHoverNeighbors?.has(node.id));
              const nodeOpacity = isConnected ? 1 : 0.15;

              return (
                <g
                  key={node.id}
                  data-node-id={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  opacity={nodeOpacity}
                  role="button"
                  tabIndex={0}
                  aria-label={node.fullLabel}
                  onMouseEnter={() => setHoveredId(node.id)}
                  onMouseLeave={() =>
                    setHoveredId((cur) => (cur === node.id ? null : cur))
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectRef.current(node.id, node.target);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    handleDoubleClickNode(node.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectRef.current(node.id, node.target);
                    }
                  }}
                  className="cursor-pointer outline-hidden"
                >
                  <title>{node.fullLabel}</title>

                  {isSelected && (
                    <circle
                      r={node.radius + 7}
                      fill="none"
                      stroke="var(--kg-edge-active)"
                      strokeWidth={2}
                      strokeDasharray="4 3"
                    />
                  )}

                  <circle
                    r={node.radius}
                    fill={style.fill}
                    stroke={
                      node.pinned ? "var(--kg-persona-stroke)" : style.stroke
                    }
                    strokeWidth={
                      node.tier === "core" ? 2.5 : node.pinned ? 2 : 1.5
                    }
                  />

                  {node.isPublic && (
                    <circle
                      cx={node.radius - 2}
                      cy={-(node.radius - 2)}
                      r={3.5}
                      fill="var(--kg-public-dot)"
                      stroke="var(--kg-canvas)"
                      strokeWidth={1}
                    />
                  )}

                  <text
                    y={node.tier === "core" ? 4 : node.radius + 13}
                    textAnchor="middle"
                    fill={
                      node.tier === "core"
                        ? "var(--kg-node-core-ink)"
                        : style.text
                    }
                    fontSize={
                      node.tier === "core"
                        ? 11
                        : node.tier === "hub"
                          ? 10.5
                          : 9.5
                    }
                    fontWeight={node.tier === "leaf" ? 500 : 700}
                    className="pointer-events-none font-mono"
                  >
                    {node.label}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      {/* Bottom-Right Zoom & Layout Controls */}
      <div className="absolute right-3 bottom-3 z-10 flex items-center gap-1.5 rounded-lg border border-line/90 bg-bg/85 px-2.5 py-1.5 font-mono text-2xs text-ink backdrop-blur-sm">
        <button
          type="button"
          onClick={() => handleZoomBy(0.8)}
          aria-label="Zoom out"
          className="rounded-sm border border-line px-2 py-0.5 hover:border-ink/40 hover:text-ink"
        >
          −
        </button>
        <input
          type="range"
          min={0.4}
          max={2.6}
          step={0.1}
          value={zoomScale}
          aria-label="Graph zoom slider"
          onChange={(e) => handleZoomSlider(Number(e.target.value))}
          className="w-16 cursor-pointer accent-ink sm:w-24"
        />
        <button
          type="button"
          onClick={() => handleZoomBy(1.25)}
          aria-label="Zoom in"
          className="rounded-sm border border-line px-2 py-0.5 hover:border-ink/40 hover:text-ink"
        >
          +
        </button>
        <span className="hidden px-1 text-3xs text-mute tabular-nums sm:inline">
          {Math.round(zoomScale * 100)}%
        </span>
        <button
          type="button"
          onClick={handleUnpinAll}
          className="rounded-sm border border-line px-2 py-0.5 text-3xs text-mute hover:text-ink"
        >
          Unpin all
        </button>
        <button
          type="button"
          onClick={handleResetView}
          className="rounded-sm border border-line-strong bg-ink/10 px-2 py-0.5 text-3xs text-ink hover:bg-white/10"
        >
          Reset view
        </button>
      </div>
    </div>
  );
}
