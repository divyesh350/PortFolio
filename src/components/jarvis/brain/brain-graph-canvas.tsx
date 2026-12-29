/**
 * @file brain-graph-canvas.tsx
 * @description Monochrome 2D-projected 3D Neural Brain canvas for `/brain`.
 *              Mirrors the Today page `NeuralCoreCanvas` 3D point-cloud brain,
 *              cortical wave propagation, orbital cluster ring, and glowing
 *              3D Bezier synaptic tracts, while mapping every Memory, Obsidian
 *              Note, Source, Life OS Goal, Entity Hub, and Ghost into 3D
 *              cortical lobes with hover memory previews and smooth camera focus.
 *
 * @responsibilities
 * - 3D point-cloud brain shell with ambient neural wave propagation
 * - Deterministic 3D cortical lobe placement for BrainNodeDto items
 * - Interactive 3D orbit drag, wheel zoom, and smooth focusNode camera rotation
 * - 3D Bezier synaptic edges with animated photon sparks & branch pulses
 * - Floating hover preview card showing what each node holds (memory & info)
 * - Outer orbital cluster ring matching Today Neural Core HUD
 *
 * @dependencies
 * - BrainNodeDto / BrainEdgeDto / ToolCallEventDto: Graph and SSE types
 *
 * @usedBy
 * - brain-hud-client.tsx
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { computeSafeDpr } from "@/components/jarvis/spatial/three/use-webgl-lifecycle";
import {
  observeSceneTheme,
  readSceneColors,
  startVisibleSceneLoop,
} from "@/components/jarvis/spatial/three/canvas-scene-lifecycle";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type {
  BrainEdgeDto,
  BrainNodeDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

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

interface Node3D {
  id: string;
  raw: BrainNodeDto;
  x: number;
  y: number;
  z: number;
  act: number;
  hold: number;
}

interface ProjectedNode {
  node: Node3D;
  sx: number;
  sy: number;
  pz: number;
  f: number;
  r: number;
}

interface BranchSeg {
  a: [number, number, number];
  b: [number, number, number];
  t: number;
  dep: number;
}

interface HoverPreview {
  node: BrainNodeDto;
  x: number;
  y: number;
}

const DESKTOP_LEFT_PAD = 280;
const DESKTOP_RIGHT_PAD = 332;
const DESKTOP_TOP_PAD = 112;
const DESKTOP_BOTTOM_PAD = 128;

function getStageCenter(w: number, h: number, spatial = false) {
  const mobile = w < (spatial ? 1100 : 1024);
  const leftPad = mobile ? 0 : DESKTOP_LEFT_PAD;
  const rightPad = mobile ? 0 : DESKTOP_RIGHT_PAD;
  const topPad = mobile ? 104 : DESKTOP_TOP_PAD;
  const bottomPad = mobile ? 120 : DESKTOP_BOTTOM_PAD;
  const midW = Math.max(260, w - leftPad - rightPad);
  const midH = Math.max(240, h - topPad - bottomPad);
  const cx = leftPad + midW / 2;
  const cy = mobile ? h * 0.42 : topPad + midH / 2;
  const sc = Math.min(midW / 3.9, mobile ? h * 0.2 : h * 0.255);
  return {
    cx,
    cy,
    midW,
    midH,
    sc,
    mobile,
    leftPad,
    rightPad,
    topPad,
    bottomPad,
  };
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normVec(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function bezierPoint3D(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  t: number,
  arch = 0.28,
): [number, number, number] {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const mz = (a.z + b.z) / 2;
  const n = normVec([mx, my, mz]);
  const cx = mx + n[0] * arch;
  const cy = my + n[1] * arch;
  const cz = mz + n[2] * arch;
  const u = 1 - t;
  return [
    u * u * a.x + 2 * u * t * cx + t * t * b.x,
    u * u * a.y + 2 * u * t * cy + t * t * b.y,
    u * u * a.z + 2 * u * t * cz + t * t * b.z,
  ];
}

/**
 * Maps each BrainNodeDto deterministically into a 3D cortical lobe position
 * inside/on the neural brain sphere so related knowledge clusters together.
 */
function placeNodesInBrain3D(nodes: BrainNodeDto[]): Node3D[] {
  const lobeCenters: Record<
    BrainNodeDto["nodeType"],
    [number, number, number]
  > = {
    memory: [-0.45, 0.12, 0.35], // Hippocampus / Temporal
    note: [0.05, -0.45, 0.55], // Prefrontal / Frontal
    source: [0.15, -0.1, -0.75], // Occipital / Sensory
    life: [0.48, -0.45, 0.05], // Motor / Parietal
    hub: [0.0, 0.05, 0.0], // Inner Association Core
    ghost: [-0.25, 0.55, -0.4], // Outer Periphery
  };

  const groups = new Map<BrainNodeDto["nodeType"], BrainNodeDto[]>();
  for (const n of nodes) {
    const list = groups.get(n.nodeType) ?? [];
    list.push(n);
    groups.set(n.nodeType, list);
  }

  const out: Node3D[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (const [nodeType, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => a.id.localeCompare(b.id));
    const center = lobeCenters[nodeType] ?? [0, 0, 0];
    const count = Math.max(1, sorted.length);

    sorted.forEach((raw, idx) => {
      const h = hashStr(raw.id);
      const u1 = ((h & 0xffff) / 0xffff) * 2 - 1;
      const u2 = (((h >>> 16) & 0xffff) / 0xffff) * 2 - 1;

      // Fibonacci distribution around the lobe direction
      const yOff = 1 - (idx / Math.max(1, count - 1 || 1)) * 2;
      const rSlice = Math.sqrt(Math.max(0, 1 - yOff * yOff));
      const theta = goldenAngle * idx + u1 * 0.25;

      const localX = Math.cos(theta) * rSlice;
      const localY = yOff;
      const localZ = Math.sin(theta) * rSlice;

      const deg = raw.degree ?? 0;
      const spread = nodeType === "hub" ? 0.38 : 0.48;
      const targetRadius =
        nodeType === "ghost"
          ? 0.98
          : nodeType === "hub"
            ? 0.28 + Math.min(0.28, deg * 0.02)
            : 0.78 + Math.min(0.18, deg * 0.015) + u2 * 0.08;

      const blended = normVec([
        center[0] * 1.15 + localX * spread,
        center[1] * 1.15 + localY * spread,
        center[2] * 1.15 + localZ * spread,
      ]);

      out.push({
        id: raw.id,
        raw,
        x: blended[0] * targetRadius,
        y: blended[1] * targetRadius * 0.9,
        z: blended[2] * targetRadius * 1.06,
        act: 0,
        hold: 0,
      });
    });
  }

  return out;
}

function nodeRadius(n: BrainNodeDto): number {
  const deg = n.degree ?? 0;
  if (n.nodeType === "source") return 6.5;
  if (n.nodeType === "note") return 5.5 + Math.min(3.5, deg * 0.3);
  if (n.nodeType === "hub") return 5 + Math.min(4, deg * 0.28);
  if (n.nodeType === "life") return 6;
  if (n.nodeType === "ghost") return 4;
  return 5 + Math.min(3.5, deg * 0.28);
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
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);

  const nodes3dRef = useRef<Node3D[]>([]);
  const nodeMapRef = useRef<Map<string, Node3D>>(new Map());
  const edgesRef = useRef<BrainEdgeDto[]>(edges);
  const selectedIdRef = useRef<string | null>(selectedNodeId);
  const highlightedRef = useRef<ReadonlySet<string>>(highlightedNodeIds);
  const activeClusterRef = useRef(activeCluster);
  const clusterItemsRef = useRef(clusterItems);
  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectClusterRef = useRef(onSelectCluster);

  const focusFnRef = useRef<(nodeId: string) => void>(() => {});
  const resetFnRef = useRef<() => void>(() => {});
  const zoomFnRef = useRef<(factor: number) => void>(() => {});
  const pulseFnRef = useRef<(ids: string[]) => void>(() => {});

  useEffect(() => {
    const placed = placeNodesInBrain3D(nodes);
    const prevMap = nodeMapRef.current;
    for (const n of placed) {
      const old = prevMap.get(n.id);
      if (old) {
        n.act = old.act;
        n.hold = old.hold;
      }
    }
    nodes3dRef.current = placed;
    nodeMapRef.current = new Map(placed.map((n) => [n.id, n]));
  }, [nodes]);

  useEffect(() => {
    edgesRef.current = edges;
  }, [edges]);

  useEffect(() => {
    selectedIdRef.current = selectedNodeId;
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
    onSelectNodeRef.current = onSelectNode;
  }, [onSelectNode]);

  useEffect(() => {
    onSelectClusterRef.current = onSelectCluster;
  }, [onSelectCluster]);

  useImperativeHandle(ref, () => ({
    focusNode: (nodeId) => focusFnRef.current(nodeId),
    resetView: () => resetFnRef.current(),
    fitGraph: () => resetFnRef.current(),
    zoomBy: (factor) => zoomFnRef.current(factor),
    pulseNodes: (ids) => pulseFnRef.current(ids),
  }));

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    let W = 0;
    let H = 0;
    let DPR = 1;
    let cx0 = 0;
    let cy0 = 0;
    let sc = 160;
    let fgRgb = "233,233,231";
    let bgRgb = "11,11,12";

    const readColors = () => {
      const colors = readSceneColors(cv);
      fgRgb = colors.foreground;
      bgRgb = colors.background;
    };

    const resize = () => {
      DPR = computeSafeDpr(window.innerWidth, window.devicePixelRatio || 1);
      W = cv.clientWidth;
      H = cv.clientHeight;
      cv.width = W * DPR;
      cv.height = H * DPR;
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      const st = getStageCenter(W, H, Boolean(cv.closest(".jarvis-spatial")));
      cx0 = st.cx;
      cy0 = st.cy;
      sc = st.sc;
      readColors();
    };

    resize();
    window.addEventListener("resize", resize);
    const stopThemeObserver = observeSceneTheme(cv, readColors);
    const ro =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    ro?.observe(cv);

    // Deterministic 3D cortical point-cloud (matching Today Neural Core)
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const sph = (): [number, number, number] => {
      const u = rnd() * 2 - 1;
      const t = rnd() * 6.283;
      const r = Math.sqrt(1 - u * u);
      return [r * Math.cos(t), u, r * Math.sin(t)];
    };

    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k < 1100; k++) {
      const [dx, dy, dz] = sph();
      const shell = rnd() < 0.78;
      const r = shell ? 0.94 + 0.06 * rnd() : 0.25 + 0.65 * Math.cbrt(rnd());
      const w = shell
        ? 1 + 0.045 * Math.sin(dx * 9 + dy * 7) * Math.sin(dz * 8)
        : 1;
      pts.push([dx * r * w, dy * r * w * 0.92, dz * r * w * 1.06]);
    }
    const N = pts.length;
    const adj: number[][] = Array.from({ length: N }, () => []);
    const corticalEdges: Array<[number, number]> = [];
    for (let i = 0; i < N; i++) {
      const pi = pts[i];
      if (!pi) continue;
      const best: Array<[number, number]> = [];
      for (let j = 0; j < N; j++) {
        if (j === i) continue;
        const pj = pts[j];
        if (!pj) continue;
        const d = Math.hypot(pi[0] - pj[0], pi[1] - pj[1], pi[2] - pj[2]);
        if (d < 0.21) best.push([d, j]);
      }
      best.sort((a, b) => a[0] - b[0]);
      for (const [, j] of best.slice(0, 3)) {
        corticalEdges.push([i, j]);
        adj[i]?.push(j);
        adj[j]?.push(i);
      }
    }

    const energy = new Float32Array(N);
    const queue: Array<{ i: number; at: number; amp: number }> = [];
    const branches: Array<{ segs: BranchSeg[]; t0: number }> = [];

    const jit = (
      d: [number, number, number],
      k: number,
    ): [number, number, number] =>
      normVec([
        d[0] + (rnd() - 0.5) * k * 2,
        d[1] + (rnd() - 0.5) * k * 2,
        d[2] + (rnd() - 0.5) * k * 2,
      ]);

    const spawnBranch = (n: Node3D) => {
      const segs: BranchSeg[] = [];
      const o = normVec([n.x, n.y, n.z]);
      const rec = (
        p: [number, number, number],
        d: [number, number, number],
        len: number,
        dep: number,
        t: number,
      ) => {
        if (dep > 2) return;
        const q: [number, number, number] = [
          p[0] + d[0] * len,
          p[1] + d[1] * len,
          p[2] + d[2] * len,
        ];
        segs.push({ a: p, b: q, t, dep });
        for (let i = 0; i < (dep < 1 ? 2 : 1); i++) {
          rec(q, jit(d, 0.75), len * 0.7, dep + 1, t + 0.12);
        }
      };
      for (let k = 0; k < 2; k++) {
        rec([n.x, n.y, n.z], jit(o, 0.65), 0.2, 0, k * 0.06);
      }
      branches.push({ segs, t0: performance.now() });
    };

    pulseFnRef.current = (ids) => {
      const now = performance.now();
      for (const id of ids) {
        const n = nodeMapRef.current.get(id);
        if (n) {
          n.act = 1;
          n.hold = now + 2600;
          spawnBranch(n);
        }
      }
    };

    const unsub = subscribeSignals?.((ev) => {
      const now = performance.now();
      const targetTypes =
        ev.toolId === "obsidian"
          ? ["note"]
          : ev.toolId === "life_os"
            ? ["life"]
            : ["memory", "note"];
      let fired = 0;
      for (const n of nodes3dRef.current) {
        if (targetTypes.includes(n.raw.nodeType) && fired < 5) {
          n.act = 1;
          n.hold = now + 2000;
          if (fired < 2) spawnBranch(n);
          fired++;
        }
      }
    });

    // Camera state
    let ry = 0.25;
    let rx = 0.18;
    let vry = 0;
    let vrx = 0;
    let zoomFactor = 1.0;
    let targetZoom = 1.0;
    let camAnim: {
      startRy: number;
      startRx: number;
      startZoom: number;
      endRy: number;
      endRx: number;
      endZoom: number;
      t0: number;
      dur: number;
    } | null = null;

    focusFnRef.current = (nodeId) => {
      const n = nodeMapRef.current.get(nodeId);
      if (!n) return;
      // Solve ry, rx to bring (n.x, n.y, n.z) to front (+z)
      const desiredRy = Math.atan2(-n.x, n.z);
      const horiz = Math.hypot(n.x, n.z);
      const desiredRx = Math.max(-0.9, Math.min(0.9, Math.atan2(n.y, horiz)));
      // Shortest angular delta for ry
      let deltaRy = (desiredRy - ry) % (Math.PI * 2);
      if (deltaRy > Math.PI) deltaRy -= Math.PI * 2;
      if (deltaRy < -Math.PI) deltaRy += Math.PI * 2;
      camAnim = {
        startRy: ry,
        startRx: rx,
        startZoom: zoomFactor,
        endRy: ry + deltaRy,
        endRx: desiredRx,
        endZoom: Math.max(zoomFactor, 1.25),
        t0: performance.now(),
        dur: 560,
      };
      targetZoom = Math.max(zoomFactor, 1.25);
      n.act = 1;
      n.hold = performance.now() + 2600;
      spawnBranch(n);
    };

    resetFnRef.current = () => {
      camAnim = {
        startRy: ry,
        startRx: rx,
        startZoom: zoomFactor,
        endRy: 0.25,
        endRx: 0.18,
        endZoom: 1.0,
        t0: performance.now(),
        dur: 450,
      };
      targetZoom = 1.0;
    };

    zoomFnRef.current = (factor) => {
      targetZoom = Math.max(0.65, Math.min(2.6, targetZoom * factor));
      camAnim = null;
    };

    // Pointer interaction
    let drag = false;
    let moved = false;
    let lx = 0;
    let ly = 0;
    let hx = -9999;
    let hy = -9999;
    let hoveredNodeId: string | null = null;
    let hoveredPillId: BrainNodeDto["nodeType"] | "all" | null = null;
    let lastProjected: ProjectedNode[] = [];
    let pillHitboxes: Array<{
      id: BrainNodeDto["nodeType"] | "all";
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];

    const onDown = (e: PointerEvent) => {
      drag = true;
      moved = false;
      lx = e.clientX;
      ly = e.clientY;
      camAnim = null;
      cv.setPointerCapture(e.pointerId);
    };

    const onMove = (e: PointerEvent) => {
      const rect = cv.getBoundingClientRect();
      hx = e.clientX - rect.left;
      hy = e.clientY - rect.top;

      if (drag) {
        const dx = e.clientX - lx;
        const dy = e.clientY - ly;
        if (Math.hypot(dx, dy) > 3) moved = true;
        ry += dx * 0.0055;
        rx = Math.max(-1.05, Math.min(1.05, rx + dy * 0.0055));
        vry = dx * 0.003;
        vrx = dy * 0.003;
        lx = e.clientX;
        ly = e.clientY;
        setHoverPreview(null);
        return;
      }

      // Hit-test front-to-back
      let found: ProjectedNode | null = null;
      for (let i = lastProjected.length - 1; i >= 0; i--) {
        const pn = lastProjected[i];
        if (!pn) continue;
        if (Math.hypot(hx - pn.sx, hy - pn.sy) < Math.max(12, pn.r + 6)) {
          found = pn;
          break;
        }
      }

      if (found) {
        if (hoveredNodeId !== found.node.id) {
          hoveredNodeId = found.node.id;
        }
        setHoverPreview({
          node: found.node.raw,
          x: found.sx,
          y: found.sy,
        });
      } else {
        if (hoveredNodeId !== null) {
          hoveredNodeId = null;
          setHoverPreview(null);
        }
      }

      hoveredPillId = null;
      for (const pill of pillHitboxes) {
        if (
          Math.abs(hx - pill.x) <= pill.w / 2 + 4 &&
          Math.abs(hy - pill.y) <= pill.h / 2 + 4
        ) {
          hoveredPillId = pill.id;
          break;
        }
      }
      cv.style.cursor =
        found || hoveredPillId ? "pointer" : drag ? "grabbing" : "grab";
    };

    const onUp = (e: PointerEvent) => {
      if (!moved) {
        const rect = cv.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;

        for (const pill of pillHitboxes) {
          if (
            Math.abs(px - pill.x) <= pill.w / 2 + 4 &&
            Math.abs(py - pill.y) <= pill.h / 2 + 4
          ) {
            onSelectClusterRef.current?.(pill.id);
            drag = false;
            return;
          }
        }

        let clicked: ProjectedNode | null = null;
        for (let i = lastProjected.length - 1; i >= 0; i--) {
          const pn = lastProjected[i];
          if (!pn) continue;
          if (Math.hypot(px - pn.sx, py - pn.sy) < Math.max(13, pn.r + 7)) {
            clicked = pn;
            break;
          }
        }
        if (clicked) {
          onSelectNodeRef.current(clicked.node.raw);
          focusFnRef.current(clicked.node.id);
        } else {
          onSelectNodeRef.current(null);
        }
      }
      drag = false;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.09 : 0.92;
      targetZoom = Math.max(0.65, Math.min(2.6, targetZoom * factor));
      camAnim = null;
    };

    const onLeave = () => {
      hx = -9999;
      hy = -9999;
      hoveredNodeId = null;
      setHoverPreview(null);
    };

    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    cv.addEventListener("pointerleave", onLeave);
    cv.addEventListener("wheel", onWheel, { passive: false });

    let lastT = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;

      if (camAnim) {
        const rawT = Math.min(1, (now - camAnim.t0) / camAnim.dur);
        const ease = 1 - Math.pow(1 - rawT, 3);
        ry = camAnim.startRy + (camAnim.endRy - camAnim.startRy) * ease;
        rx = camAnim.startRx + (camAnim.endRx - camAnim.startRx) * ease;
        zoomFactor =
          camAnim.startZoom + (camAnim.endZoom - camAnim.startZoom) * ease;
        if (rawT >= 1) camAnim = null;
      } else {
        zoomFactor += (targetZoom - zoomFactor) * Math.min(1, dt * 10);
        if (!drag) {
          if (Math.abs(vry) > 0.0002 || Math.abs(vrx) > 0.0002) {
            ry += vry;
            rx = Math.max(-1.05, Math.min(1.05, rx + vrx));
            vry *= 0.92;
            vrx *= 0.92;
          } else if (
            !reducedMotion &&
            !hoveredNodeId &&
            !selectedIdRef.current
          ) {
            ry += dt * 0.1;
          }
        }
      }

      const cy = Math.cos(ry);
      const sy = Math.sin(ry);
      const cx = Math.cos(rx);
      const sx = Math.sin(rx);
      const effSc = sc * zoomFactor;

      const project = (x: number, y: number, z: number) => {
        const x1 = x * cy - z * sy;
        const z1 = x * sy + z * cy;
        const y2 = y * cx - z1 * sx;
        const z2 = y * sx + z1 * cx;
        const f = 4 / Math.max(1.2, 4 - z2);
        return {
          x: cx0 + x1 * effSc * f,
          y: cy0 + y2 * effSc * f,
          z: z2,
          f,
        };
      };

      ctx.clearRect(0, 0, W, H);

      // Background subtle radial atmosphere
      const bgGrad = ctx.createRadialGradient(
        cx0,
        cy0,
        effSc * 0.1,
        cx0,
        cy0,
        effSc * 2.1,
      );
      bgGrad.addColorStop(0, `rgba(${fgRgb},0.03)`);
      bgGrad.addColorStop(1, `rgba(${fgRgb},0)`);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Outer orbital cluster ring (matching Today HUD)
      const items = clusterItemsRef.current;
      const orbitRx = sc * 1.62;
      const orbitRy = sc * 1.24;
      ctx.beginPath();
      ctx.ellipse(cx0, cy0, orbitRx, orbitRy, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${fgRgb},0.11)`;
      ctx.lineWidth = 1;
      ctx.stroke();

      pillHitboxes = [];
      if (items.length > 0 && W > 500) {
        ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = "center";
        items.forEach((item, idx) => {
          const th = -Math.PI / 2 + (idx / items.length) * Math.PI * 2;
          const x = cx0 + Math.cos(th) * orbitRx;
          const y = cy0 + Math.sin(th) * orbitRy;
          const label = `${item.label.toUpperCase()} · ${item.count}`;
          const pillW = Math.max(58, ctx.measureText(label).width + 18);
          const pillH = 21;
          pillHitboxes.push({ id: item.id, x, y, w: pillW, h: pillH });

          const isActive = activeClusterRef.current === item.id;
          const isHov = hoveredPillId === item.id;

          ctx.beginPath();
          ctx.roundRect(x - pillW / 2, y - pillH / 2, pillW, pillH, pillH / 2);
          ctx.fillStyle = isActive
            ? `rgba(${fgRgb},0.94)`
            : `rgba(${bgRgb},0.88)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},${isActive || isHov ? 0.92 : 0.26})`;
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = isActive
            ? `rgba(${bgRgb},1)`
            : `rgba(${fgRgb},${isHov ? 1 : 0.78})`;
          ctx.fillText(label, x, y + 3.2);
        });
        ctx.textAlign = "left";
      }

      // Latitude rings
      for (let l = -2; l <= 2; l++) {
        const y = l * 0.36;
        const rr = Math.sqrt(Math.max(0.05, 1 - y * y)) * 1.03;
        ctx.beginPath();
        for (let i = 0; i <= 48; i++) {
          const a = (i / 48) * 6.283;
          const p = project(
            Math.cos(a) * rr,
            y * 0.94,
            Math.sin(a) * rr * 1.06,
          );
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = `rgba(${fgRgb},0.05)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Ambient neural wave propagation on cortical shell
      const curNodes = nodes3dRef.current;
      curNodes.forEach((n) => {
        const tg = n.hold > now ? 0.8 : 0;
        if (n.act < tg) n.act = Math.min(tg, n.act + dt * 3);
        else n.act = Math.max(tg, n.act - dt * 0.6);
      });

      if (!reducedMotion && rnd() < dt * 6) {
        queue.push({ i: (rnd() * N) | 0, at: now, amp: 1 });
      }
      for (let k = queue.length - 1; k >= 0; k--) {
        const q = queue[k];
        if (q && q.at <= now) {
          queue.splice(k, 1);
          energy[q.i] = Math.max(energy[q.i] ?? 0, q.amp);
          if (q.amp > 0.3 && queue.length < 220) {
            for (const j of adj[q.i] ?? []) {
              queue.push({ i: j, at: now + 85, amp: q.amp * 0.72 });
            }
          }
        }
      }

      const decay = Math.exp(-dt * 2.6);
      const g = new Float32Array(N);
      const shellProj: Array<{ x: number; y: number; z: number; f: number }> =
        [];
      const activeNodes = curNodes.filter((n) => n.act > 0.04);

      for (let i = 0; i < N; i++) {
        const pt = pts[i];
        if (!pt) continue;
        const nextE = (energy[i] ?? 0) * decay;
        energy[i] = nextE;
        let v = nextE;
        for (const an of activeNodes) {
          const d2 =
            (pt[0] - an.x) ** 2 + (pt[1] - an.y) ** 2 + (pt[2] - an.z) ** 2;
          v += an.act * Math.exp(-d2 / 0.08);
        }
        g[i] = Math.min(1, v);
        shellProj.push(project(pt[0], pt[1], pt[2]));
      }

      // Cortical shell wireframe
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      for (const [a, b] of corticalEdges) {
        const pa = shellProj[a];
        const pb = shellProj[b];
        if (!pa || !pb) continue;
        if ((g[a] ?? 0) + (g[b] ?? 0) > 0.25) continue;
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.strokeStyle = `rgba(${fgRgb},0.055)`;
      ctx.stroke();

      for (const [a, b] of corticalEdges) {
        const pa = shellProj[a];
        const pb = shellProj[b];
        if (!pa || !pb) continue;
        const v = ((g[a] ?? 0) + (g[b] ?? 0)) / 2;
        if (v < 0.14) continue;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.strokeStyle = `rgba(${fgRgb},${Math.min(0.65, v * 0.8)})`;
        ctx.lineWidth = 0.6 + v * 0.8;
        ctx.stroke();
      }

      // Cortical shell particles
      for (let i = 0; i < shellProj.length; i++) {
        const p = shellProj[i];
        if (!p) continue;
        const dp = (p.z + 1.3) / 2.6;
        const v = g[i] ?? 0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, (0.65 + 0.9 * dp) * p.f + v * 2.2, 0, 6.283);
        ctx.fillStyle = `rgba(${fgRgb},${0.1 + 0.32 * dp + 0.55 * v})`;
        ctx.fill();
      }

      // Active focus / neighbor set
      const selId = selectedIdRef.current;
      const focusId = hoveredNodeId ?? selId;
      const neighborIds = new Set<string>();
      if (focusId) {
        neighborIds.add(focusId);
        for (const e of edgesRef.current) {
          if (e.source === focusId) neighborIds.add(e.target);
          if (e.target === focusId) neighborIds.add(e.source);
        }
      }

      // 3D Synaptic Knowledge Edges
      const nMap = nodeMapRef.current;
      for (const edge of edgesRef.current) {
        const na = nMap.get(edge.source);
        const nb = nMap.get(edge.target);
        if (!na || !nb) continue;

        const isIncident =
          focusId && (edge.source === focusId || edge.target === focusId);
        const dimmed = Boolean(focusId && !isIncident);
        const alpha = isIncident ? 0.68 : dimmed ? 0.05 : 0.16;

        ctx.beginPath();
        const steps = isIncident ? 18 : 10;
        for (let i = 0; i <= steps; i++) {
          const [bx, by, bz] = bezierPoint3D(na, nb, i / steps, 0.22);
          const p = project(bx, by, bz);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = `rgba(${fgRgb},${alpha})`;
        ctx.lineWidth = isIncident ? 1.4 : 0.7;
        ctx.stroke();

        // Photon spark along incident edges
        if (isIncident && !reducedMotion) {
          const u = (now * 0.00055 + (hashStr(edge.id) % 100) / 100) % 1;
          const [px3, py3, pz3] = bezierPoint3D(na, nb, u, 0.22);
          const sp = project(px3, py3, pz3);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 2.3 * sp.f, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${fgRgb},0.95)`;
          ctx.fill();
        }
      }

      // Branching dendrite pulses
      for (let k = branches.length - 1; k >= 0; k--) {
        const br = branches[k];
        if (!br) continue;
        const age = (now - br.t0) / 1000;
        if (age > 2.2) {
          branches.splice(k, 1);
          continue;
        }
        const fade = age < 0.8 ? 1 : 1 - (age - 0.8) / 1.4;
        for (const s of br.segs) {
          const u = Math.max(0, Math.min(1, (age - s.t) / 0.22));
          if (u <= 0) continue;
          const pa = project(s.a[0], s.a[1], s.a[2]);
          const pb = project(
            s.a[0] + (s.b[0] - s.a[0]) * u,
            s.a[1] + (s.b[1] - s.a[1]) * u,
            s.a[2] + (s.b[2] - s.a[2]) * u,
          );
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
          ctx.strokeStyle = `rgba(${fgRgb},${0.65 * fade})`;
          ctx.lineWidth = Math.max(0.5, (1.4 - s.dep * 0.35) * fade);
          ctx.stroke();
        }
      }

      // Project & depth-sort knowledge nodes (back to front)
      const projected: ProjectedNode[] = curNodes.map((node) => {
        const p = project(node.x, node.y, node.z);
        return {
          node,
          sx: p.x,
          sy: p.y,
          pz: p.z,
          f: p.f,
          r: nodeRadius(node.raw) * p.f,
        };
      });
      projected.sort((a, b) => a.pz - b.pz);
      lastProjected = projected;

      // Render 3D knowledge nodes
      ctx.font = '500 9.5px "JetBrains Mono", ui-monospace, monospace';
      for (const pn of projected) {
        const { node, sx: nx, sy: ny, pz, r } = pn;
        const raw = node.raw;
        const isSel = selId === node.id;
        const isHov = hoveredNodeId === node.id;
        const isHi = highlightedRef.current.has(node.id);
        const isNeighbor = neighborIds.has(node.id);
        const dimmed = Boolean(focusId && !isNeighbor && !isHi);
        const depthAlpha = Math.max(0.24, Math.min(1, (pz + 1.1) / 1.9));
        const alpha = dimmed ? depthAlpha * 0.22 : depthAlpha;

        if (isSel || isHov || isHi || node.act > 0.1) {
          ctx.beginPath();
          ctx.arc(nx, ny, r + 6 + Math.sin(now / 220) * 1.5, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${fgRgb},${isSel || isHov ? 0.72 : 0.38})`;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }

        // Shape by nodeType
        ctx.fillStyle =
          isSel || isHov ? `rgba(${fgRgb},0.98)` : `rgba(${bgRgb},0.92)`;
        ctx.strokeStyle = `rgba(${fgRgb},${isSel || isHov || isHi ? 0.98 : alpha * 0.92})`;
        ctx.lineWidth = isSel || isHov ? 1.8 : 1.1;

        if (raw.nodeType === "note") {
          ctx.beginPath();
          ctx.roundRect(nx - r * 0.85, ny - r * 0.85, r * 1.7, r * 1.7, 2);
          ctx.fill();
          ctx.stroke();
        } else if (raw.nodeType === "source") {
          drawPolygon(ctx, nx, ny, r * 1.15, 4, Math.PI / 4);
          ctx.fill();
          ctx.stroke();
        } else if (raw.nodeType === "life") {
          drawPolygon(ctx, nx, ny, r * 1.1, 6, Math.PI / 6);
          ctx.fill();
          ctx.stroke();
        } else if (raw.nodeType === "ghost") {
          ctx.save();
          ctx.setLineDash([2.5, 2.5]);
          ctx.beginPath();
          ctx.arc(nx, ny, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(nx, ny, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        if (raw.nodeType === "memory" && !isSel && !isHov) {
          ctx.beginPath();
          ctx.arc(nx, ny, Math.max(1.5, r * 0.38), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${fgRgb},${alpha * 0.85})`;
          ctx.fill();
        }

        // Boxed labels for front hemisphere, selected, hovered, or high-degree nodes
        const showLabel =
          isSel ||
          isHov ||
          isHi ||
          isNeighbor ||
          (pz > 0.25 && ((raw.degree ?? 0) >= 2 || curNodes.length <= 28));
        if (showLabel && !dimmed) {
          const text =
            raw.label.length > 22 ? `${raw.label.slice(0, 20)}…` : raw.label;
          const tw = ctx.measureText(text).width;
          const bx = nx + r + 6;
          const by = ny - 8;
          ctx.beginPath();
          ctx.roundRect(bx, by, tw + 10, 16, 4);
          ctx.fillStyle = isSel ? `rgba(${fgRgb},0.94)` : `rgba(${bgRgb},0.86)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},${isSel || isHov ? 0.85 : 0.28})`;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = isSel
            ? `rgba(${bgRgb},1)`
            : `rgba(${fgRgb},${Math.min(1, alpha + 0.2)})`;
          ctx.fillText(text, bx + 5, by + 11);
        }
      }
    };

    const stopLoop = startVisibleSceneLoop(cv, frame, resize);

    return () => {
      stopLoop();
      stopThemeObserver();
      ro?.disconnect();
      window.removeEventListener("resize", resize);
      cv.removeEventListener("pointerdown", onDown);
      cv.removeEventListener("pointermove", onMove);
      cv.removeEventListener("pointerup", onUp);
      cv.removeEventListener("pointerleave", onLeave);
      cv.removeEventListener("wheel", onWheel);
      unsub?.();
    };
  }, [subscribeSignals]);

  // Clamp floating hover memory card within viewport
  const cardLeft = hoverPreview
    ? Math.min(
        typeof window !== "undefined" ? window.innerWidth - 310 : 800,
        Math.max(16, hoverPreview.x + 18),
      )
    : 0;
  const cardTop = hoverPreview
    ? Math.min(
        typeof window !== "undefined" ? window.innerHeight - 190 : 600,
        Math.max(88, hoverPreview.y - 24),
      )
    : 0;

  return (
    <div className="relative size-full select-none">
      <canvas
        ref={canvasRef}
        className="block size-full touch-none"
        aria-label="3D Neural Brain Knowledge Graph"
      />

      {/* Floating Memory & Information Preview on Hover */}
      {hoverPreview ? (
        <div
          className="jv-brain-hover pointer-events-none absolute z-30 w-72 rounded-xl border border-cd-line-strong bg-cd-surface/95 p-3 shadow-2xl backdrop-blur-md"
          style={
            {
              "--jv-hover-x": `${cardLeft}px`,
              left: `${cardLeft}px`,
              top: `${cardTop}px`,
            } as React.CSSProperties
          }
        >
          <div className="flex items-center justify-between gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            <span>
              {hoverPreview.node.nodeType} · {hoverPreview.node.category}
            </span>
            <span>{hoverPreview.node.degree ?? 0} links</span>
          </div>
          <div className="mt-1 text-xs font-semibold text-cd-text">
            {hoverPreview.node.label}
          </div>
          {hoverPreview.node.content || hoverPreview.node.sublabel ? (
            <p className="mt-1.5 line-clamp-4 rounded-md border border-cd-line/70 bg-cd-bg/70 p-2 text-xs/relaxed text-cd-text-soft">
              {hoverPreview.node.content || hoverPreview.node.sublabel}
            </p>
          ) : (
            <p className="mt-1 font-mono text-3xs text-cd-faint">
              Click node to load full memory &amp; provenance
            </p>
          )}
          {hoverPreview.node.tags?.length ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {hoverPreview.node.tags.slice(0, 4).map((tag) => (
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
      ) : null}
    </div>
  );
});
