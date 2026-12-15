/**
 * @file brain-graph-canvas.tsx
 * @description Monochrome d3-force 2D Canvas Knowledge Graph showing memory nodes,
 *              Obsidian notes, source anchors, and typed provenance/semantic links.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import type { BrainEdgeDto, BrainNodeDto } from "@/components/jarvis/types";

interface SimNode extends SimulationNodeDatum {
  id: string;
  raw: BrainNodeDto;
  x: number;
  y: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  raw: BrainEdgeDto;
}

export interface BrainGraphHandle {
  focusNode: (nodeId: string) => void;
  resetView: () => void;
}

interface BrainGraphCanvasProps {
  nodes: BrainNodeDto[];
  edges: BrainEdgeDto[];
  selectedNodeId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  onSelectNode: (node: BrainNodeDto | null) => void;
}

function nodeRadius(n: BrainNodeDto): number {
  const deg = n.degree ?? 0;
  if (n.nodeType === "source") return 11;
  if (n.nodeType === "note") return 9 + Math.min(5, deg * 0.5);
  if (n.nodeType === "hub") return 7 + Math.min(6, deg * 0.4);
  if (n.nodeType === "life") return 9;
  if (n.nodeType === "ghost") return 6;
  return 7.5 + Math.min(4, deg * 0.4);
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  sides: number,
  rot = 0,
) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i * Math.PI * 2) / sides;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export const BrainGraphCanvas = forwardRef<
  BrainGraphHandle,
  BrainGraphCanvasProps
>(function BrainGraphCanvas(
  { nodes, edges, selectedNodeId, highlightedNodeIds, onSelectNode },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simLinksRef = useRef<SimLink[]>([]);
  const transformRef = useRef({ x: 0, y: 0, k: 1 });
  const zoomBehaviorRef = useRef<ZoomBehavior<
    HTMLCanvasElement,
    unknown
  > | null>(null);

  const selectedRef = useRef(selectedNodeId);
  const highlightedRef = useRef(highlightedNodeIds);
  const onSelectRef = useRef(onSelectNode);

  useEffect(() => {
    selectedRef.current = selectedNodeId;
  }, [selectedNodeId]);

  useEffect(() => {
    highlightedRef.current = highlightedNodeIds;
  }, [highlightedNodeIds]);

  useEffect(() => {
    onSelectRef.current = onSelectNode;
  }, [onSelectNode]);

  useImperativeHandle(ref, () => ({
    focusNode: (nodeId) => {
      const cv = canvasRef.current;
      const zb = zoomBehaviorRef.current;
      const target = simNodesRef.current.find((n) => n.id === nodeId);
      if (!cv || !zb || !target) return;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      const k = Math.max(1.15, transformRef.current.k);
      const next = zoomIdentity
        .translate(w / 2 - target.x * k, h / 2 - target.y * k)
        .scale(k);
      select(cv).call(zb.transform, next);
    },
    resetView: () => {
      const cv = canvasRef.current;
      const zb = zoomBehaviorRef.current;
      if (!cv || !zb) return;
      select(cv).call(zb.transform, zoomIdentity);
    },
  }));

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const w = cv.clientWidth || 900;
    const h = cv.clientHeight || 650;

    // Preserve positions of existing nodes when filters toggle
    const prevPos = new Map(
      simNodesRef.current.map((n) => [n.id, { x: n.x, y: n.y }]),
    );

    const simNodes: SimNode[] = nodes.map((n, idx) => {
      const old = prevPos.get(n.id);
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2;
      const rad = 140 + (idx % 5) * 35;
      return {
        id: n.id,
        raw: n,
        x: old ? old.x : w / 2 + Math.cos(angle) * rad,
        y: old ? old.y : h / 2 + Math.sin(angle) * rad,
      };
    });
    const nodeById = new Map(simNodes.map((n) => [n.id, n]));

    const simLinks: SimLink[] = [];
    for (const e of edges) {
      const s = nodeById.get(e.source);
      const t = nodeById.get(e.target);
      if (s && t) {
        simLinks.push({ source: s, target: t, raw: e });
      }
    }

    simNodesRef.current = simNodes;
    simLinksRef.current = simLinks;

    const simulation = forceSimulation<SimNode>(simNodes)
      .force(
        "link",
        forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance((d) =>
            d.raw.edgeType === "sourced_from"
              ? 64
              : d.raw.edgeType === "semantic_similarity"
                ? 105
                : 82,
          )
          .strength((d) =>
            d.raw.edgeType === "semantic_similarity" ? 0.35 : 0.65,
          ),
      )
      .force("charge", forceManyBody().strength(-190).distanceMax(380))
      .force("center", forceCenter(w / 2, h / 2))
      .force(
        "collide",
        forceCollide<SimNode>((d) => nodeRadius(d.raw) + 14),
      );

    // Pre-tick lightly so initial layout settles cleanly
    simulation.tick(60);

    let draggingNode: SimNode | null = null;
    let hoveredNode: SimNode | null = null;
    let pointerDownPos = { x: 0, y: 0 };

    const toWorld = (clientX: number, clientY: number) => {
      const rect = cv.getBoundingClientRect();
      const t = transformRef.current;
      return {
        wx: (clientX - rect.left - t.x) / t.k,
        wy: (clientY - rect.top - t.y) / t.k,
        sx: clientX - rect.left,
        sy: clientY - rect.top,
      };
    };

    const findNodeAt = (wx: number, wy: number): SimNode | null => {
      for (let i = simNodes.length - 1; i >= 0; i--) {
        const n = simNodes[i];
        if (!n) continue;
        const r = nodeRadius(n.raw) + 6;
        if (Math.hypot(n.x - wx, n.y - wy) <= r) return n;
      }
      return null;
    };

    const zb = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.25, 4])
      .filter((event: Event) => {
        if (event.type === "mousedown" || event.type === "pointerdown") {
          const pe = event as PointerEvent;
          const { wx, wy } = toWorld(pe.clientX, pe.clientY);
          if (findNodeAt(wx, wy)) return false;
        }
        return true;
      })
      .on("zoom", (event) => {
        transformRef.current = event.transform;
      });

    zoomBehaviorRef.current = zb;
    select(cv).call(zb);

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      const { wx, wy } = toWorld(e.clientX, e.clientY);
      const hit = findNodeAt(wx, wy);
      if (hit) {
        draggingNode = hit;
        hit.fx = hit.x;
        hit.fy = hit.y;
        simulation.alphaTarget(0.25).restart();
        cv.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const { wx, wy } = toWorld(e.clientX, e.clientY);
      if (draggingNode) {
        draggingNode.fx = wx;
        draggingNode.fy = wy;
        return;
      }
      hoveredNode = findNodeAt(wx, wy);
      cv.style.cursor = hoveredNode ? "pointer" : "grab";
    };

    const onPointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(
        e.clientX - pointerDownPos.x,
        e.clientY - pointerDownPos.y,
      );
      if (draggingNode) {
        draggingNode.fx = null;
        draggingNode.fy = null;
        draggingNode = null;
        simulation.alphaTarget(0);
      }
      if (dist < 6) {
        const { wx, wy } = toWorld(e.clientX, e.clientY);
        const hit = findNodeAt(wx, wy);
        onSelectRef.current(hit ? hit.raw : null);
      }
    };

    cv.addEventListener("pointerdown", onPointerDown);
    cv.addEventListener("pointermove", onPointerMove);
    cv.addEventListener("pointerup", onPointerUp);

    let rafId = 0;
    const render = (now: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = cv.clientWidth;
      const ch = cv.clientHeight;
      if (cv.width !== cw * dpr || cv.height !== ch * dpr) {
        cv.width = cw * dpr;
        cv.height = ch * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const t = transformRef.current;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(t.k, t.k);

      const selId = selectedRef.current;
      const highlights = highlightedRef.current;
      const neighborSet = new Set<string>();
      if (selId) {
        neighborSet.add(selId);
        for (const l of simLinks) {
          const s = l.source as SimNode;
          const tg = l.target as SimNode;
          if (s.id === selId) neighborSet.add(tg.id);
          if (tg.id === selId) neighborSet.add(s.id);
        }
      }

      // Draw edges
      for (const l of simLinks) {
        const s = l.source as SimNode;
        const tg = l.target as SimNode;
        const touchesSel = selId ? s.id === selId || tg.id === selId : false;
        const dimmed = Boolean(selId && !touchesSel);
        const et = l.raw.edgeType;

        ctx.save();
        if (et === "semantic_similarity") {
          ctx.setLineDash([4, 4]);
        } else if (et === "tagged_with" || et === "shared_entity") {
          ctx.setLineDash([2, 3]);
        } else if (et === "supersedes") {
          ctx.setLineDash([6, 3]);
        }

        const alpha = dimmed ? 0.08 : touchesSel ? 0.92 : 0.32;
        ctx.strokeStyle =
          et === "sourced_from" && touchesSel
            ? `rgba(74,222,128,${alpha})`
            : `rgba(233,233,231,${alpha})`;
        ctx.lineWidth = touchesSel ? 1.6 : 0.9;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(tg.x, tg.y);
        ctx.stroke();

        // Directional arrowhead for provenance & wikilinks
        if (l.raw.directed && !dimmed) {
          const dx = tg.x - s.x;
          const dy = tg.y - s.y;
          const len = Math.hypot(dx, dy) || 1;
          const r = nodeRadius(tg.raw) + 4;
          const ax = tg.x - (dx / len) * r;
          const ay = tg.y - (dy / len) * r;
          const ang = Math.atan2(dy, dx);
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(
            ax - Math.cos(ang - 0.45) * 6,
            ay - Math.sin(ang - 0.45) * 6,
          );
          ctx.lineTo(
            ax - Math.cos(ang + 0.45) * 6,
            ay - Math.sin(ang + 0.45) * 6,
          );
          ctx.closePath();
          ctx.fillStyle = ctx.strokeStyle;
          ctx.fill();
        }

        // Animated pulse dot & label on focused links
        if (touchesSel) {
          const p = (now / 1400 + (s.x + tg.y) * 0.001) % 1;
          const px = s.x + (tg.x - s.x) * p;
          const py = s.y + (tg.y - s.y) * p;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(px, py, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(233,233,231,0.95)";
          ctx.fill();

          if (l.raw.label) {
            const mx = (s.x + tg.x) / 2;
            const my = (s.y + tg.y) / 2;
            ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
            ctx.textAlign = "center";
            ctx.fillStyle = "rgba(155,155,163,0.95)";
            ctx.fillText(l.raw.label, mx, my - 4);
          }
        }
        ctx.restore();
      }

      // Draw nodes
      ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const n of simNodes) {
        const raw = n.raw;
        const r = nodeRadius(raw);
        const isSel = selId === n.id;
        const isHov = hoveredNode?.id === n.id;
        const isHighlight = highlights.has(n.id);
        const isDimmed = Boolean(
          selId && !neighborSet.has(n.id) && !isHighlight,
        );
        const alpha = isDimmed ? 0.16 : 1;

        ctx.save();
        if (isHighlight || isSel) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = isHighlight
            ? "rgba(74,222,128,0.75)"
            : "rgba(233,233,231,0.7)";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        if (raw.nodeType === "note") {
          ctx.beginPath();
          ctx.roundRect(n.x - r, n.y - r, r * 2, r * 2, 3);
        } else if (raw.nodeType === "source") {
          drawPolygon(ctx, n.x, n.y, r + 1.5, 4, Math.PI / 4);
        } else if (raw.nodeType === "life") {
          drawPolygon(ctx, n.x, n.y, r + 1, 6, 0);
        } else {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        }

        if (raw.nodeType === "ghost") {
          ctx.setLineDash([2, 2]);
          ctx.fillStyle = `rgba(11,11,12,${0.8 * alpha})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(155,155,163,${0.6 * alpha})`;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = isSel
            ? "rgba(236,236,234,0.96)"
            : raw.nodeType === "hub"
              ? `rgba(23,23,27,${0.95 * alpha})`
              : raw.nodeType === "source"
                ? `rgba(233,233,231,${0.22 * alpha})`
                : `rgba(17,17,19,${0.94 * alpha})`;
          ctx.fill();
          ctx.strokeStyle = isSel
            ? "rgba(255,255,255,1)"
            : raw.nodeType === "note"
              ? `rgba(212,212,216,${0.82 * alpha})`
              : raw.nodeType === "hub"
                ? `rgba(155,155,163,${0.55 * alpha})`
                : `rgba(233,233,231,${0.75 * alpha})`;
          ctx.lineWidth = isSel || isHov ? 1.8 : 1.1;
          ctx.stroke();
        }

        // Public-safe firewall indicator dot
        if (raw.isPublic && !isDimmed) {
          ctx.beginPath();
          ctx.arc(n.x + r * 0.72, n.y - r * 0.72, 2.8, 0, Math.PI * 2);
          ctx.fillStyle = "#10b981";
          ctx.fill();
        }

        // Labels (always show for selected, hovered, highlighted, notes, sources, or zoomed in)
        const showLabel =
          isSel ||
          isHov ||
          isHighlight ||
          neighborSet.has(n.id) ||
          raw.nodeType === "source" ||
          t.k >= 1.05 ||
          (raw.degree ?? 0) >= 2;
        if (showLabel && !isDimmed) {
          ctx.textAlign = "center";
          ctx.fillStyle = isSel
            ? "rgba(236,236,234,1)"
            : `rgba(214,214,210,${0.85 * alpha})`;
          const text =
            raw.label.length > 26 ? `${raw.label.slice(0, 24)}…` : raw.label;
          ctx.fillText(text, n.x, n.y + r + 12);
        }

        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      simulation.stop();
      cv.removeEventListener("pointerdown", onPointerDown);
      cv.removeEventListener("pointermove", onPointerMove);
      cv.removeEventListener("pointerup", onPointerUp);
    };
  }, [nodes, edges]);

  return (
    <canvas
      ref={canvasRef}
      aria-label="JARVIS Brain memory references and link graph"
      className="absolute inset-0 block size-full touch-none select-none"
    />
  );
});
