/**
 * @file brain-graph-canvas.tsx
 * @description Spatial Monochrome Neural Core Knowledge Graph canvas for `/brain`.
 *              Combines a d3-force memory/provenance constellation with an ambient
 *              3D cortical point-cloud backdrop, outer cluster orbital pills,
 *              curved synaptic strands, live SSE pulse bursts, and boxed labels.
 *
 * @responsibilities
 * - Force-directed layout and zoom/pan viewport centered in the safe HUD stage
 * - Ambient 3D point-cloud and orbital reticle framing matching NeuralCoreCanvas
 * - Curved Bezier synaptic links with directional arrows and photon sparks
 * - Live telemetry pulse reaction for RAG, Obsidian, and memory events
 * - Smooth imperative camera navigation (focusNode, fitGraph, zoomBy, resetView)
 *
 * @dependencies
 * - d3-force: Physics simulation for nodes and typed links
 * - d3-selection / d3-zoom: Smooth pan and zoom pointer behavior
 * - ToolCallEventDto / BrainNodeDto / BrainEdgeDto: Graph and SSE types
 *
 * @usedBy
 * - brain-hud-client.tsx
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
import type {
  BrainEdgeDto,
  BrainNodeDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

interface SimNode extends SimulationNodeDatum {
  id: string;
  raw: BrainNodeDto;
  x: number;
  y: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  raw: BrainEdgeDto;
  curveSign: number;
}

export interface OrbitClusterItem {
  id: BrainNodeDto["nodeType"] | "all";
  label: string;
  count: number;
}

export interface BrainGraphHandle {
  focusNode: (nodeId: string) => void;
  resetView: () => void;
  fitGraph: () => void;
  zoomBy: (factor: number) => void;
  pulseNodes: (nodeIds: string[]) => void;
}

interface BrainGraphCanvasProps {
  nodes: BrainNodeDto[];
  edges: BrainEdgeDto[];
  selectedNodeId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  activeCluster: BrainNodeDto["nodeType"] | "all";
  clusterItems: OrbitClusterItem[];
  onSelectNode: (node: BrainNodeDto | null) => void;
  onSelectCluster?: (cluster: BrainNodeDto["nodeType"] | "all") => void;
  subscribeSignals?: (cb: (event: ToolCallEventDto) => void) => () => void;
}

interface CameraAnim {
  startX: number;
  startY: number;
  startK: number;
  targetX: number;
  targetY: number;
  targetK: number;
  t0: number;
  duration: number;
}

interface AmbientPoint {
  x: number;
  y: number;
  z: number;
}

const DESKTOP_LEFT_PAD = 280;
const DESKTOP_RIGHT_PAD = 332;
const DESKTOP_TOP_PAD = 112;
const DESKTOP_BOTTOM_PAD = 128;

function getStageCenter(w: number, h: number) {
  const mobile = w < 1024;
  const leftPad = mobile ? 0 : DESKTOP_LEFT_PAD;
  const rightPad = mobile ? 0 : DESKTOP_RIGHT_PAD;
  const topPad = mobile ? 104 : DESKTOP_TOP_PAD;
  const bottomPad = mobile ? 120 : DESKTOP_BOTTOM_PAD;
  const midW = Math.max(260, w - leftPad - rightPad);
  const midH = Math.max(240, h - topPad - bottomPad);
  const cx = leftPad + midW / 2;
  const cy = mobile ? h * 0.42 : topPad + midH / 2;
  const sc = Math.min(midW / 3.9, mobile ? h * 0.2 : h * 0.255);
  return { cx, cy, midW, midH, sc, mobile };
}

function nodeRadius(n: BrainNodeDto): number {
  const deg = n.degree ?? 0;
  if (n.nodeType === "source") return 11;
  if (n.nodeType === "note") return 9 + Math.min(5, deg * 0.45);
  if (n.nodeType === "hub") return 7 + Math.min(6, deg * 0.38);
  if (n.nodeType === "life") return 9.5;
  if (n.nodeType === "ghost") return 6.5;
  return 8 + Math.min(4.5, deg * 0.38);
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

function quadPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const u = 1 - t;
  return [
    u * u * x0 + 2 * u * t * cx + t * t * x1,
    u * u * y0 + 2 * u * t * cy + t * t * y1,
  ];
}

function edgeControlPoint(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  curveSign: number,
): [number, number] {
  const mx = (sx + tx) / 2;
  const my = (sy + ty) / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy) || 1;
  const curveAmp = Math.min(26, len * 0.14) * curveSign;
  return [mx - (dy / len) * curveAmp, my + (dx / len) * curveAmp];
}

export const BrainGraphCanvas = forwardRef<
  BrainGraphHandle,
  BrainGraphCanvasProps
>(function BrainGraphCanvas(
  {
    nodes,
    edges,
    selectedNodeId,
    highlightedNodeIds,
    activeCluster,
    clusterItems,
    onSelectNode,
    onSelectCluster,
    subscribeSignals,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simLinksRef = useRef<SimLink[]>([]);
  const transformRef = useRef({ x: 0, y: 0, k: 1 });
  const cameraAnimRef = useRef<CameraAnim | null>(null);
  const zoomBehaviorRef = useRef<ZoomBehavior<
    HTMLCanvasElement,
    unknown
  > | null>(null);

  const selectedRef = useRef(selectedNodeId);
  const highlightedRef = useRef(highlightedNodeIds);
  const activeClusterRef = useRef(activeCluster);
  const clusterItemsRef = useRef(clusterItems);
  const onSelectRef = useRef(onSelectNode);
  const onSelectClusterRef = useRef(onSelectCluster);
  const pulseMapRef = useRef<Map<string, number>>(new Map());
  const globalWaveRef = useRef<number>(0);

  useEffect(() => {
    selectedRef.current = selectedNodeId;
  }, [selectedNodeId]);

  useEffect(() => {
    highlightedRef.current = highlightedNodeIds;
  }, [highlightedNodeIds]);

  useEffect(() => {
    activeClusterRef.current = activeCluster;
  }, [activeCluster]);

  useEffect(() => {
    clusterItemsRef.current = clusterItems;
  }, [clusterItems]);

  useEffect(() => {
    onSelectRef.current = onSelectNode;
  }, [onSelectNode]);

  useEffect(() => {
    onSelectClusterRef.current = onSelectCluster;
  }, [onSelectCluster]);

  useEffect(() => {
    if (!subscribeSignals) return;
    return subscribeSignals((ev) => {
      if (
        ev.regionId === "rag" ||
        ev.toolId === "brain_rag" ||
        ev.toolId === "obsidian"
      ) {
        globalWaveRef.current = performance.now() + 2600;
        const nodesList = simNodesRef.current;
        for (const n of nodesList) {
          if (
            (ev.toolId === "obsidian" && n.raw.nodeType === "note") ||
            (ev.toolId === "brain_rag" && n.raw.nodeType === "memory")
          ) {
            pulseMapRef.current.set(n.id, performance.now() + 2400);
          }
        }
      }
    });
  }, [subscribeSignals]);

  const animateCameraTo = (
    targetX: number,
    targetY: number,
    targetK: number,
  ) => {
    const t = transformRef.current;
    cameraAnimRef.current = {
      startX: t.x,
      startY: t.y,
      startK: t.k,
      targetX,
      targetY,
      targetK,
      t0: performance.now(),
      duration: 380,
    };
  };

  useImperativeHandle(ref, () => ({
    focusNode: (nodeId) => {
      const cv = canvasRef.current;
      const target = simNodesRef.current.find((n) => n.id === nodeId);
      if (!cv || !target) return;
      const w = cv.clientWidth || 900;
      const h = cv.clientHeight || 650;
      const { cx, cy } = getStageCenter(w, h);
      const k = Math.max(1.25, Math.min(2.2, transformRef.current.k));
      animateCameraTo(cx - target.x * k, cy - target.y * k, k);
      pulseMapRef.current.set(nodeId, performance.now() + 2200);
    },
    resetView: () => {
      animateCameraTo(0, 0, 1);
    },
    zoomBy: (factor) => {
      const cv = canvasRef.current;
      if (!cv) return;
      const w = cv.clientWidth || 900;
      const h = cv.clientHeight || 650;
      const { cx, cy } = getStageCenter(w, h);
      const t = transformRef.current;
      const nextK = Math.max(0.28, Math.min(3.8, t.k * factor));
      const worldX = (cx - t.x) / t.k;
      const worldY = (cy - t.y) / t.k;
      animateCameraTo(cx - worldX * nextK, cy - worldY * nextK, nextK);
    },
    fitGraph: () => {
      const cv = canvasRef.current;
      const ns = simNodesRef.current;
      if (!cv || ns.length === 0) return;
      const w = cv.clientWidth || 900;
      const h = cv.clientHeight || 650;
      const { cx, cy, midW, midH } = getStageCenter(w, h);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of ns) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
      const spanX = Math.max(160, maxX - minX + 90);
      const spanY = Math.max(160, maxY - minY + 90);
      const k = Math.max(
        0.35,
        Math.min(1.6, Math.min(midW / spanX, midH / spanY) * 0.85),
      );
      const midNodeX = (minX + maxX) / 2;
      const midNodeY = (minY + maxY) / 2;
      animateCameraTo(cx - midNodeX * k, cy - midNodeY * k, k);
    },
    pulseNodes: (nodeIds) => {
      const until = performance.now() + 2600;
      for (const id of nodeIds) {
        pulseMapRef.current.set(id, until);
      }
      globalWaveRef.current = until;
    },
  }));

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    let fgRgb = "233,233,231";
    let bgRgb = "11,11,12";
    const readColors = () => {
      fgRgb = "233,233,231";
      bgRgb = "11,11,12";
      const bgStyle = getComputedStyle(document.documentElement)
        .getPropertyValue("--cd-bg")
        .trim();
      if (bgStyle === "#f3f3f1") {
        fgRgb = "20,20,20";
        bgRgb = "243,243,241";
      }
    };
    readColors();

    const w = cv.clientWidth || 900;
    const h = cv.clientHeight || 650;
    const stage = getStageCenter(w, h);

    // Deterministic 3D ambient cortical point shell for background depth
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const ambientPts: AmbientPoint[] = [];
    for (let i = 0; i < 240; i++) {
      const u = rnd() * 2 - 1;
      const t = rnd() * Math.PI * 2;
      const rShell = Math.sqrt(1 - u * u);
      const rad = 0.88 + 0.14 * rnd();
      ambientPts.push({
        x: rShell * Math.cos(t) * rad,
        y: u * rad,
        z: rShell * Math.sin(t) * rad,
      });
    }

    // Preserve positions of existing nodes when filters change
    const prevPos = new Map(
      simNodesRef.current.map((n) => [n.id, { x: n.x, y: n.y }]),
    );

    const simNodes: SimNode[] = nodes.map((n, idx) => {
      const old = prevPos.get(n.id);
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2;
      const rad = 110 + (idx % 5) * 32;
      return {
        id: n.id,
        raw: n,
        x: old ? old.x : stage.cx + Math.cos(angle) * rad,
        y: old ? old.y : stage.cy + Math.sin(angle) * rad,
      };
    });
    const nodeById = new Map(simNodes.map((n) => [n.id, n]));

    const pairCounts = new Map<string, number>();
    const simLinks: SimLink[] = [];
    for (const e of edges) {
      const s = nodeById.get(e.source);
      const t = nodeById.get(e.target);
      if (s && t) {
        const key = s.id < t.id ? `${s.id}|${t.id}` : `${t.id}|${s.id}`;
        const occ = pairCounts.get(key) ?? 0;
        pairCounts.set(key, occ + 1);
        const dirFactor = occ % 2 === 0 ? 1 : -1;
        const mag = occ === 0 ? 0.45 : 0.65 + occ * 0.45;
        simLinks.push({
          source: s,
          target: t,
          raw: e,
          curveSign: dirFactor * mag,
        });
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
                ? 104
                : 82,
          )
          .strength((d) =>
            d.raw.edgeType === "semantic_similarity" ? 0.35 : 0.68,
          ),
      )
      .force("charge", forceManyBody().strength(-195).distanceMax(380))
      .force("center", forceCenter(stage.cx, stage.cy))
      .force(
        "collide",
        forceCollide<SimNode>((d) => nodeRadius(d.raw) + 15),
      );

    simulation.tick(64);

    let draggingNode: SimNode | null = null;
    let hoveredNode: SimNode | null = null;
    let hoveredOrbitIdx: number | null = null;
    let pointerDownPos = { x: 0, y: 0 };
    let pointerScreen = { x: -1, y: -1 };
    let ringAngle = -Math.PI / 2;

    const orbitPillRects: Array<{
      id: BrainNodeDto["nodeType"] | "all";
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];

    const toWorld = (clientX: number, clientY: number) => {
      const rect = cv.getBoundingClientRect();
      const t = transformRef.current;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        wx: (sx - t.x) / t.k,
        wy: (sy - t.y) / t.k,
        sx,
        sy,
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

    const findOrbitPillAt = (sx: number, sy: number): number | null => {
      for (let i = 0; i < orbitPillRects.length; i++) {
        const p = orbitPillRects[i];
        if (!p) continue;
        if (
          Math.abs(sx - p.x) <= p.w / 2 + 4 &&
          Math.abs(sy - p.y) <= p.h / 2 + 4
        ) {
          return i;
        }
      }
      return null;
    };

    const zb = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.25, 4])
      .filter((event: Event) => {
        if (event.type === "mousedown" || event.type === "pointerdown") {
          const pe = event as PointerEvent;
          const { wx, wy, sx, sy } = toWorld(pe.clientX, pe.clientY);
          if (findOrbitPillAt(sx, sy) !== null) return false;
          if (findNodeAt(wx, wy)) return false;
        }
        return true;
      })
      .on("zoom", (event) => {
        if (event.sourceEvent) {
          cameraAnimRef.current = null;
        }
        transformRef.current = event.transform;
      });

    zoomBehaviorRef.current = zb;
    select(cv).call(zb);

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      const { wx, wy, sx, sy } = toWorld(e.clientX, e.clientY);
      if (findOrbitPillAt(sx, sy) !== null) return;
      const hit = findNodeAt(wx, wy);
      if (hit) {
        draggingNode = hit;
        hit.fx = hit.x;
        hit.fy = hit.y;
        simulation.alphaTarget(0.24).restart();
        cv.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const { wx, wy, sx, sy } = toWorld(e.clientX, e.clientY);
      pointerScreen = { x: sx, y: sy };
      if (draggingNode) {
        draggingNode.fx = wx;
        draggingNode.fy = wy;
        return;
      }
      hoveredOrbitIdx = findOrbitPillAt(sx, sy);
      hoveredNode = hoveredOrbitIdx === null ? findNodeAt(wx, wy) : null;
      cv.style.cursor =
        hoveredOrbitIdx !== null || hoveredNode ? "pointer" : "grab";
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
        const { wx, wy, sx, sy } = toWorld(e.clientX, e.clientY);
        const orbitHit = findOrbitPillAt(sx, sy);
        if (orbitHit !== null && orbitPillRects[orbitHit]) {
          onSelectClusterRef.current?.(orbitPillRects[orbitHit].id);
          return;
        }
        const hit = findNodeAt(wx, wy);
        onSelectRef.current(hit ? hit.raw : null);
      }
    };

    cv.addEventListener("pointerdown", onPointerDown);
    cv.addEventListener("pointermove", onPointerMove);
    cv.addEventListener("pointerup", onPointerUp);

    const drawLabelBox = (
      text: string,
      cx: number,
      cy: number,
      alpha: number,
      borderAlpha = 0,
    ) => {
      const padX = 5;
      const boxH = 14;
      const tw = ctx.measureText(text).width;
      const bx = cx - tw / 2 - padX;
      const by = cy - boxH / 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + padX * 2, boxH, 3);
      ctx.fillStyle = `rgba(${bgRgb},${Math.min(0.9, 0.84 * alpha + 0.1)})`;
      ctx.fill();
      if (borderAlpha > 0) {
        ctx.strokeStyle = `rgba(${fgRgb},${borderAlpha})`;
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
      ctx.fillStyle = `rgba(${fgRgb},${alpha})`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cy + 0.5);
    };

    let rafId = 0;
    let lastTime = performance.now();

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = cv.clientWidth;
      const ch = cv.clientHeight;
      if (
        cw > 0 &&
        ch > 0 &&
        (cv.width !== cw * dpr || cv.height !== ch * dpr)
      ) {
        cv.width = cw * dpr;
        cv.height = ch * dpr;
        readColors();
      }

      // Smooth camera lerp when focusNode / fitGraph / zoomBy / resetView runs
      const anim = cameraAnimRef.current;
      if (anim) {
        const p = Math.min(1, (now - anim.t0) / anim.duration);
        const eased = 1 - Math.pow(1 - p, 3);
        const nx = anim.startX + (anim.targetX - anim.startX) * eased;
        const ny = anim.startY + (anim.targetY - anim.startY) * eased;
        const nk = anim.startK + (anim.targetK - anim.startK) * eased;
        select(cv).call(zb.transform, zoomIdentity.translate(nx, ny).scale(nk));
        if (p >= 1) cameraAnimRef.current = null;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const st = getStageCenter(cw || 900, ch || 650);

      // 1. Subtle 3D cortical backdrop sphere & latitude lines (matching NeuralCoreCanvas)
      const yaw = reducedMotion ? 0.5 : now * 0.00014;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const pit = 0.16;
      const cosP = Math.cos(pit);
      const sinP = Math.sin(pit);
      const waveActive = globalWaveRef.current > now;
      const sphereR = st.sc * 1.18;

      const project3D = (x: number, y: number, z: number) => {
        const X = x * cosY + z * sinY;
        let Z = -x * sinY + z * cosY;
        const Y = y * cosP - Z * sinP;
        Z = y * sinP + Z * cosP;
        const f = 1 / (1 - Z * 0.22);
        return { x: st.cx + X * sphereR * f, y: st.cy - Y * sphereR * f, z: Z };
      };

      for (let l = -1; l <= 1; l++) {
        const yy = l * 0.44;
        const rr = Math.sqrt(Math.max(0.05, 1 - yy * yy));
        ctx.beginPath();
        for (let i = 0; i <= 48; i++) {
          const a = (i / 48) * Math.PI * 2;
          const p = project3D(Math.cos(a) * rr, yy, Math.sin(a) * rr);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = `rgba(${fgRgb},${waveActive ? 0.09 : 0.045})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      for (let i = 0; i < ambientPts.length; i++) {
        const pt = ambientPts[i];
        if (!pt) continue;
        const p = project3D(pt.x, pt.y, pt.z);
        const depthAlpha = ((p.z + 1.2) / 2.4) * (waveActive ? 0.22 : 0.11);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.05, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${fgRgb},${Math.max(0.02, depthAlpha)})`;
        ctx.fill();
      }

      // 2. Outer Orbital Observatory Ring (screen space framing around the Brain constellation)
      const rx = Math.max(120, Math.min(st.midW * 0.44, st.sc * 1.62));
      const ry = Math.max(115, Math.min(st.midH * 0.44, st.sc * 1.52));

      ctx.beginPath();
      ctx.ellipse(st.cx, st.cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${fgRgb},${waveActive ? 0.22 : 0.12})`;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(st.cx, st.cy, rx * 0.68, ry * 0.68, 0, 0, Math.PI * 2);
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = `rgba(${fgRgb},0.06)`;
      ctx.stroke();
      ctx.setLineDash([]);

      // Gently orbit cluster pills around the ring
      const clusters = clusterItemsRef.current;
      const pauseOrbit = hoveredOrbitIdx !== null || reducedMotion;
      if (!pauseOrbit && activeClusterRef.current === "all") {
        ringAngle += dt * 0.016;
      }

      orbitPillRects.length = 0;
      if (clusters.length > 0 && !st.mobile) {
        ctx.save();
        ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        clusters.forEach((item, idx) => {
          const theta = ringAngle + (idx * Math.PI * 2) / clusters.length;
          const px = st.cx + Math.cos(theta) * rx;
          const py = st.cy + Math.sin(theta) * ry;
          const labelUpper = item.label.toUpperCase();
          const pillW = Math.max(48, ctx.measureText(labelUpper).width + 18);
          const pillH = 20;
          orbitPillRects.push({
            id: item.id,
            x: px,
            y: py,
            w: pillW,
            h: pillH,
          });

          const isActive = activeClusterRef.current === item.id;
          const isHov = hoveredOrbitIdx === idx;
          ctx.beginPath();
          ctx.roundRect(
            px - pillW / 2,
            py - pillH / 2,
            pillW,
            pillH,
            pillH / 2,
          );
          ctx.fillStyle = isActive
            ? `rgba(${fgRgb},0.94)`
            : isHov
              ? `rgba(${fgRgb},0.18)`
              : `rgba(${bgRgb},0.88)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},${isActive || isHov ? 0.92 : 0.25})`;
          ctx.lineWidth = isActive ? 1.4 : 1;
          ctx.stroke();

          ctx.fillStyle = isActive
            ? `rgba(${bgRgb},1)`
            : `rgba(${fgRgb},${isHov ? 1 : 0.72})`;
          ctx.fillText(labelUpper, px, py + 0.5);

          if (isHov) {
            drawLabelBox(`${item.count} NODES`, px, py - 17, 0.92, 0.25);
          }
        });
        ctx.restore();
      }

      // 3. World-space Graph Constellation
      const t = transformRef.current;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(t.k, t.k);

      const selId = selectedRef.current;
      const highlights = highlightedRef.current;
      const clusterFilter = activeClusterRef.current;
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

      // Draw curved synaptic edges
      for (let i = 0; i < simLinks.length; i++) {
        const l = simLinks[i];
        if (!l) continue;
        const s = l.source as SimNode;
        const tg = l.target as SimNode;
        const touchesSel = selId ? s.id === selId || tg.id === selId : false;
        const touchesCluster =
          clusterFilter === "all" ||
          s.raw.nodeType === clusterFilter ||
          tg.raw.nodeType === clusterFilter;
        const touchesRag = highlights.has(s.id) || highlights.has(tg.id);
        const dimmed = (Boolean(selId) && !touchesSel) || !touchesCluster;
        const et = l.raw.edgeType;
        const [cpx, cpy] = edgeControlPoint(s.x, s.y, tg.x, tg.y, l.curveSign);

        ctx.save();
        if (et === "semantic_similarity") {
          ctx.setLineDash([4, 4]);
        } else if (et === "tagged_with" || et === "shared_entity") {
          ctx.setLineDash([2, 3]);
        } else if (et === "supersedes") {
          ctx.setLineDash([6, 3]);
        }

        const alpha = dimmed
          ? 0.06
          : touchesSel
            ? 0.9
            : touchesRag
              ? 0.68
              : 0.26;
        ctx.strokeStyle =
          (et === "sourced_from" || touchesRag) && (touchesSel || touchesRag)
            ? `rgba(74,222,128,${alpha})`
            : `rgba(${fgRgb},${alpha})`;
        ctx.lineWidth = touchesSel ? 1.55 : touchesRag ? 1.25 : 0.85;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.quadraticCurveTo(cpx, cpy, tg.x, tg.y);
        ctx.stroke();

        // Directional arrowhead along end tangent of quadratic Bezier
        if (l.raw.directed && !dimmed) {
          const endTangentX = tg.x - cpx;
          const endTangentY = tg.y - cpy;
          const tLen = Math.hypot(endTangentX, endTangentY) || 1;
          const r = nodeRadius(tg.raw) + 4.5;
          const ax = tg.x - (endTangentX / tLen) * r;
          const ay = tg.y - (endTangentY / tLen) * r;
          const ang = Math.atan2(endTangentY, endTangentX);
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(
            ax - Math.cos(ang - 0.45) * 5.5,
            ay - Math.sin(ang - 0.45) * 5.5,
          );
          ctx.lineTo(
            ax - Math.cos(ang + 0.45) * 5.5,
            ay - Math.sin(ang + 0.45) * 5.5,
          );
          ctx.closePath();
          ctx.fillStyle = ctx.strokeStyle;
          ctx.fill();
        }

        // Traveling synaptic sparks on focused links, RAG links, or subtle ambient sample
        const ambientSpark = !dimmed && !reducedMotion && i % 5 === 0;
        if (touchesSel || touchesRag || ambientSpark) {
          const speed = touchesSel ? 1350 : touchesRag ? 1600 : 2800;
          const p = (now / speed + i * 0.23) % 1;
          const [px, py] = quadPoint(s.x, s.y, cpx, cpy, tg.x, tg.y, p);
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(px, py, touchesSel || touchesRag ? 2.2 : 1.3, 0, Math.PI * 2);
          ctx.fillStyle = touchesRag
            ? "rgba(74,222,128,0.95)"
            : `rgba(${fgRgb},${touchesSel ? 0.95 : 0.45})`;
          ctx.fill();

          if (touchesSel && l.raw.label) {
            const [mx, my] = quadPoint(s.x, s.y, cpx, cpy, tg.x, tg.y, 0.5);
            ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
            drawLabelBox(l.raw.label, mx, my - 6, 0.88, 0.16);
          }
        }
        ctx.restore();
      }

      // Draw memory nodes
      ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const n of simNodes) {
        const raw = n.raw;
        const r = nodeRadius(raw);
        const isSel = selId === n.id;
        const isHov = hoveredNode?.id === n.id;
        const isHighlight = highlights.has(n.id);
        const clusterMatch =
          clusterFilter === "all" || raw.nodeType === clusterFilter;
        const pulseUntil = pulseMapRef.current.get(n.id) ?? 0;
        const isPulsing = pulseUntil > now;
        const isDimmed =
          (!clusterMatch && !isSel && !isHighlight) ||
          Boolean(selId && !neighborSet.has(n.id) && !isHighlight);
        const alpha = isDimmed ? 0.14 : 1;

        ctx.save();

        // Outer halo for selected, RAG match, or live SSE pulse
        if (isHighlight || isSel || isPulsing) {
          const breath = reducedMotion
            ? 0
            : Math.sin(now / 220) * (isPulsing ? 3.5 : 1.8);
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 6.5 + breath, 0, Math.PI * 2);
          ctx.strokeStyle = isHighlight
            ? "rgba(74,222,128,0.78)"
            : `rgba(${fgRgb},${isPulsing ? 0.72 : 0.65})`;
          ctx.lineWidth = isSel ? 1.5 : 1.2;
          ctx.stroke();
        }

        // Geometry silhouette by node type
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
          ctx.fillStyle = `rgba(${bgRgb},${0.86 * alpha})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},${0.5 * alpha})`;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = isSel
            ? `rgba(${fgRgb},0.96)`
            : raw.nodeType === "source"
              ? `rgba(${fgRgb},${0.22 * alpha})`
              : raw.nodeType === "hub"
                ? `rgba(${bgRgb},${0.96 * alpha})`
                : `rgba(${bgRgb},${0.92 * alpha})`;
          ctx.fill();
          ctx.strokeStyle = isSel
            ? `rgba(${fgRgb},1)`
            : isHighlight
              ? `rgba(74,222,128,${0.95 * alpha})`
              : raw.nodeType === "hub"
                ? `rgba(${fgRgb},${0.52 * alpha})`
                : `rgba(${fgRgb},${0.8 * alpha})`;
          ctx.lineWidth = isSel || isHov ? 1.8 : 1.15;
          ctx.stroke();

          // Embedded memory nucleus core
          if (raw.nodeType === "memory" && raw.hasEmbedding && !isSel) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, 2.1, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${fgRgb},${0.78 * alpha})`;
            ctx.fill();
          }
        }

        // Public-safe firewall indicator dot
        if (raw.isPublic && !isDimmed) {
          ctx.beginPath();
          ctx.arc(n.x + r * 0.72, n.y - r * 0.72, 2.7, 0, Math.PI * 2);
          ctx.fillStyle = "#10b981";
          ctx.fill();
        }

        // Boxed label rendering (matching NeuralCoreCanvas.drawLabelBox)
        const showLabel =
          isSel ||
          isHov ||
          isHighlight ||
          neighborSet.has(n.id) ||
          raw.nodeType === "source" ||
          (clusterFilter !== "all" && clusterMatch) ||
          t.k >= 1.1 ||
          (raw.degree ?? 0) >= 3;

        if (showLabel && !isDimmed) {
          const text =
            raw.label.length > 26 ? `${raw.label.slice(0, 24)}…` : raw.label;
          drawLabelBox(
            text,
            n.x,
            n.y + r + 12,
            isSel || isHov ? 1 : 0.85,
            isSel ? 0.55 : isHighlight ? 0.45 : 0.14,
          );
        }

        ctx.restore();
      }

      ctx.restore();

      // Floating minimal hover readout pill
      if (hoveredNode && pointerScreen.x >= 0 && hoveredOrbitIdx === null) {
        const hn = hoveredNode.raw;
        const badge = `${hn.nodeType.toUpperCase()} · ${hn.degree ?? 0} LINKS`;
        ctx.save();
        ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        drawLabelBox(badge, pointerScreen.x, pointerScreen.y - 22, 0.96, 0.35);
        ctx.restore();
      }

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
