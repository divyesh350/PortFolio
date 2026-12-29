/**
 * @file neural-core-canvas.tsx
 * @description Monochrome 2D-projected 3D point-cloud Neural Core canvas with
 *              brain regions, human-readable orbital ring, unfolding wavy Bezier
 *              Loom branches, and live SSE signal tracts.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import {
  observeSceneTheme,
  readSceneColors,
  startVisibleSceneLoop,
} from "@/components/jarvis/spatial/three/canvas-scene-lifecycle";

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  forwardRef,
} from "react";
import { StaticCoreFallback } from "@/components/jarvis/spatial/three/static-core-fallback";
import { computeSafeDpr } from "@/components/jarvis/spatial/three/use-webgl-lifecycle";
import type {
  BrainRegionId,
  OrbitItemDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

export interface BrainRegionSpec {
  id: BrainRegionId;
  name: string;
  anatomy: string;
  x: number;
  y: number;
  z: number;
  description: string;
}

export const BRAIN_REGIONS: readonly BrainRegionSpec[] = [
  {
    id: "router",
    name: "Pre-router",
    anatomy: "Thalamus",
    x: 0,
    y: 0.05,
    z: 0.1,
    description:
      "0-token deterministic routing: fast paths, approvals, and intent classification.",
  },
  {
    id: "planner",
    name: "Planner",
    anatomy: "Prefrontal cortex",
    x: 0,
    y: 0.45,
    z: 0.89,
    description:
      "Structured multi-region fan-out splitting complex turns into parallel tasks.",
  },
  {
    id: "strategy",
    name: "StrategyAgent",
    anatomy: "Frontal association",
    x: -0.55,
    y: 0.55,
    z: 0.62,
    description:
      "High-context synthesis over dossier, resume, and career roadmap.",
  },
  {
    id: "ops",
    name: "OpsAgent",
    anatomy: "Motor cortex",
    x: 0.6,
    y: 0.75,
    z: 0.2,
    description:
      "Tasks, habits, goals, reminders, schedules, and Google Workspace sync.",
  },
  {
    id: "finance",
    name: "FinanceAgent",
    anatomy: "Parietal cortex",
    x: -0.62,
    y: 0.7,
    z: -0.35,
    description:
      "Paise ledger, monthly budgets, and proposal-gated expense approvals.",
  },
  {
    id: "voice",
    name: "VoiceAgent",
    anatomy: "Temporal lobe",
    x: -0.99,
    y: -0.1,
    z: 0.1,
    description:
      "Fast conversational path and Telegram channel message dispatch.",
  },
  {
    id: "synth",
    name: "Synthesizer",
    anatomy: "Broca’s area",
    x: 0.95,
    y: 0.1,
    z: 0.3,
    description:
      "Merges parallel specialist outputs into a crisp, grounded reply.",
  },
  {
    id: "research",
    name: "ResearchAgent",
    anatomy: "Occipital lobe",
    x: 0.35,
    y: 0.3,
    z: -0.88,
    description:
      "Firecrawl live web search, scraping, and research report capture.",
  },
  {
    id: "rag",
    name: "Brain · RAG",
    anatomy: "Hippocampus",
    x: 0.3,
    y: -0.2,
    z: -0.1,
    description:
      "pgvector + FTS hybrid retrieval over memories, resume, and Obsidian vault.",
  },
  {
    id: "tools",
    name: "Tools & Browser",
    anatomy: "Cerebellum",
    x: 0,
    y: -0.95,
    z: -0.3,
    description:
      "Playwright browser automation, B2/Neon backups, and external connectors.",
  },
] as const;

export interface LoomLeafSelection {
  orbitItem: OrbitItemDto;
  groupLabel: string;
  leafLabel: string | null;
  itemCount: number;
}

export interface NeuralCoreHandle {
  pulseRegion: (
    regionId: BrainRegionId | string,
    fromRegionId?: BrainRegionId | string | null,
    holdMs?: number,
  ) => void;
  focusOrbit: (orbitId: string) => void;
  closeLoom: () => void;
  setAudioEnergy: (rms: number) => void;
  setVoiceMode: (mode: "idle" | "listening" | "thinking" | "speaking") => void;
}

interface NeuralCoreCanvasProps {
  orbitItems: OrbitItemDto[];
  selectedRegionId: BrainRegionId | null;
  activeToolIds: ReadonlySet<string>;
  activeOrbitIds: ReadonlySet<string>;
  onSelectRegion: (region: BrainRegionSpec) => void;
  onSelectOrbitLoom: (selection: LoomLeafSelection | null) => void;
  onClickCoreOrb?: () => void;
  subscribeSignals: (cb: (event: ToolCallEventDto) => void) => () => void;
}

interface MutableRegion extends BrainRegionSpec {
  act: number;
  hold: number;
  px: number;
  py: number;
  pz: number;
}

interface BranchSeg {
  a: [number, number, number];
  b: [number, number, number];
  t: number;
  dep: number;
}

function normVec(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function bezierPoint(
  A: { x: number; y: number; z: number },
  B: { x: number; y: number; z: number },
  t: number,
): [number, number, number] {
  const mx = (A.x + B.x) / 2;
  const my = (A.y + B.y) / 2;
  const mz = (A.z + B.z) / 2;
  const n = normVec([mx, my, mz]);
  const cx = mx + n[0] * 0.35;
  const cy = my + n[1] * 0.35 + 0.3;
  const cz = mz + n[2] * 0.35;
  const u = 1 - t;
  return [
    u * u * A.x + 2 * u * t * cx + t * t * B.x,
    u * u * A.y + 2 * u * t * cy + t * t * B.y,
    u * u * A.z + 2 * u * t * cz + t * t * B.z,
  ];
}

function bz2d(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  t: number,
): [number, number] {
  const my = (ay + by) / 2;
  const u = 1 - t;
  return [
    u * u * u * ax + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * bx,
    u * u * u * ay + 3 * u * u * t * my + 3 * u * t * t * my + t * t * t * by,
  ];
}

export const NeuralCoreCanvas = forwardRef<
  NeuralCoreHandle,
  NeuralCoreCanvasProps
>(function NeuralCoreCanvas(
  {
    orbitItems,
    selectedRegionId,
    activeToolIds,
    activeOrbitIds,
    onSelectRegion,
    onSelectOrbitLoom,
    onClickCoreOrb,
    subscribeSignals,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const orbitRef = useRef(orbitItems);
  const selectedRegionRef = useRef(selectedRegionId);
  const activeToolIdsRef = useRef(activeToolIds);
  const activeOrbitIdsRef = useRef(activeOrbitIds);
  const onSelectRegionRef = useRef(onSelectRegion);
  const onSelectOrbitLoomRef = useRef(onSelectOrbitLoom);
  const onClickCoreOrbRef = useRef(onClickCoreOrb);
  const audioEnergyRef = useRef(0);
  const voiceModeRef = useRef<"idle" | "listening" | "thinking" | "speaking">(
    "idle",
  );

  useEffect(() => {
    orbitRef.current = orbitItems;
  }, [orbitItems]);

  useEffect(() => {
    selectedRegionRef.current = selectedRegionId;
  }, [selectedRegionId]);

  useEffect(() => {
    activeToolIdsRef.current = activeToolIds;
  }, [activeToolIds]);

  useEffect(() => {
    activeOrbitIdsRef.current = activeOrbitIds;
  }, [activeOrbitIds]);

  useEffect(() => {
    onSelectRegionRef.current = onSelectRegion;
  }, [onSelectRegion]);

  useEffect(() => {
    onSelectOrbitLoomRef.current = onSelectOrbitLoom;
  }, [onSelectOrbitLoom]);

  useEffect(() => {
    onClickCoreOrbRef.current = onClickCoreOrb;
  }, [onClickCoreOrb]);

  const pulseRef = useRef<
    (regionId: string, fromRegionId?: string | null, holdMs?: number) => void
  >(() => {});
  const focusOrbitRef = useRef<(orbitId: string) => void>(() => {});
  const closeLoomRef = useRef<() => void>(() => {});

  useImperativeHandle(ref, () => ({
    pulseRegion: (regionId, fromRegionId, holdMs) => {
      pulseRef.current(regionId, fromRegionId, holdMs);
    },
    focusOrbit: (orbitId) => {
      focusOrbitRef.current(orbitId);
    },
    closeLoom: () => {
      closeLoomRef.current();
    },
    setAudioEnergy: (rms) => {
      audioEnergyRef.current = Math.max(0, Math.min(1, rms));
    },
    setVoiceMode: (mode) => {
      voiceModeRef.current = mode;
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
      const nextW = Math.round(cv.clientWidth);
      const nextH = Math.round(cv.clientHeight);
      if (nextW <= 0 || nextH <= 0) return;
      W = nextW;
      H = nextH;
      cv.width = Math.round(W * DPR);
      cv.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      const mobile = W < (cv.closest(".jarvis-spatial") ? 1100 : 1024);
      const leftPad = mobile ? 0 : 284;
      const rightPad = mobile ? 0 : 332;
      const midW = Math.max(220, W - leftPad - rightPad);
      const portrait = H > W * 1.15;
      cx0 = leftPad + midW / 2;
      cy0 = mobile ? H * (portrait ? 0.36 : 0.43) : H * 0.455;
      // Keep sphere scale strictly isotropic so portrait/narrow panes never distort it.
      const maxDim = Math.min(midW / 3.9, mobile ? H * 0.165 : H * 0.19);
      sc = Math.max(52, Math.min(maxDim, Math.min(W, H) * 0.25));
      readColors();
    };

    resize();
    window.addEventListener("resize", resize);
    const stopThemeObserver = observeSceneTheme(cv, readColors);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => resize())
        : null;
    ro?.observe(cv);

    // Deterministic point-cloud sphere (1,300 nodes)
    let seed = 7;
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
    for (let k = 0; k < 1300; k++) {
      const [dx, dy, dz] = sph();
      const shell = rnd() < 0.78;
      const r = shell ? 0.94 + 0.06 * rnd() : 0.25 + 0.65 * Math.cbrt(rnd());
      const w = shell
        ? 1 + 0.04 * Math.sin(dx * 9 + dy * 7) * Math.sin(dz * 8)
        : 1;
      pts.push([dx * r * w, dy * r * w, dz * r * w]);
    }
    const N = pts.length;
    const adj: number[][] = Array.from({ length: N }, () => []);
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < N; i++) {
      const pi = pts[i];
      if (!pi) continue;
      const best: Array<[number, number]> = [];
      for (let j = 0; j < N; j++) {
        if (j === i) continue;
        const pj = pts[j];
        if (!pj) continue;
        const d = Math.hypot(pi[0] - pj[0], pi[1] - pj[1], pi[2] - pj[2]);
        if (d < 0.2) best.push([d, j]);
      }
      best.sort((a, b) => a[0] - b[0]);
      for (const [, j] of best.slice(0, 3)) {
        edges.push([i, j]);
        adj[i]?.push(j);
        adj[j]?.push(i);
      }
    }

    const regions: MutableRegion[] = BRAIN_REGIONS.map((r) => ({
      ...r,
      act: 0,
      hold: 0,
      px: 0,
      py: 0,
      pz: 0,
    }));
    const regionMap = new Map<string, MutableRegion>(
      regions.map((r) => [r.id, r]),
    );

    const tracts: Array<{ a: MutableRegion; b: MutableRegion; t0: number }> =
      [];
    const branches: Array<{ segs: BranchSeg[]; t0: number }> = [];
    const energy = new Float32Array(N);
    const queue: Array<{ i: number; at: number; amp: number }> = [];

    const jit = (
      d: [number, number, number],
      k: number,
    ): [number, number, number] =>
      normVec([
        d[0] + (rnd() - 0.5) * k * 2,
        d[1] + (rnd() - 0.5) * k * 2,
        d[2] + (rnd() - 0.5) * k * 2,
      ]);

    const spawnBranch = (r: MutableRegion) => {
      const segs: BranchSeg[] = [];
      const o = normVec([r.x, r.y, r.z]);
      const rec = (
        p: [number, number, number],
        d: [number, number, number],
        len: number,
        dep: number,
        t: number,
      ) => {
        if (dep > 3) return;
        const q: [number, number, number] = [
          p[0] + d[0] * len,
          p[1] + d[1] * len,
          p[2] + d[2] * len,
        ];
        segs.push({ a: p, b: q, t, dep });
        const count = dep < 2 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          rec(q, jit(d, 0.8), len * 0.72, dep + 1, t + 0.13);
        }
      };
      for (let k = 0; k < 3; k++) {
        rec([r.x, r.y, r.z], jit(o, 0.7), 0.26, 0, k * 0.07);
      }
      branches.push({ segs, t0: performance.now() });
    };

    let lastSignalRegion = "router";
    pulseRef.current = (regionId, fromRegionId, holdMs = 2200) => {
      const target = regionMap.get(regionId) ?? regionMap.get("router");
      if (!target) return;
      const fromKey = fromRegionId ?? lastSignalRegion;
      const fromReg = regionMap.get(fromKey);
      if (fromReg && fromReg.id !== target.id) {
        tracts.push({ a: fromReg, b: target, t0: performance.now() });
      }
      target.act = 1;
      target.hold = performance.now() + holdMs;
      spawnBranch(target);
      lastSignalRegion = target.id;
    };

    const unsub = subscribeSignals((ev) => {
      pulseRef.current(
        ev.regionId,
        null,
        ev.status === "running" ? 3600 : 1800,
      );
      if (ev.eventType === "token" || ev.eventType === "done") {
        for (let i = 0; i < N; i += 3) {
          energy[i] = Math.max(energy[i] ?? 0, rnd());
        }
      }
    });

    let yaw = 0.6;
    let pit = 0.14;
    const spin = reducedMotion ? 0 : 0.0014;
    let drag = false;
    let lx = 0;
    let ly = 0;
    let mx = -1;
    let my = -1;
    let moved = 0;
    let ringA = 0;
    let loomIndex: number | null = null;
    let loomT = 0;
    let leafSel: { gl: string; l: string | null } | null = null;
    let hovRegion: MutableRegion | null = null;
    let ringHovIdx: number | null = null;
    let loomHov: { gl: string; l: string | null; n: number } | null = null;

    focusOrbitRef.current = (orbitId) => {
      const idx = orbitRef.current.findIndex((o) => o.id === orbitId);
      const item = idx >= 0 ? orbitRef.current[idx] : undefined;
      if (item) {
        loomIndex = idx;
        loomT = performance.now();
        leafSel = null;
        onSelectOrbitLoomRef.current({
          orbitItem: item,
          groupLabel: item.branches[0]?.label ?? item.title,
          leafLabel: null,
          itemCount: item.branches.length,
        });
      }
    };

    closeLoomRef.current = () => {
      loomIndex = null;
      leafSel = null;
      loomHov = null;
      onSelectOrbitLoomRef.current(null);
    };

    const project = (x: number, y: number, z: number) => {
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      const X = x * c + z * s;
      let Z = -x * s + z * c;
      const cp = Math.cos(pit);
      const sp = Math.sin(pit);
      const Y = y * cp - Z * sp;
      Z = y * sp + Z * cp;
      const f = 1 / (1 - Z * 0.22);
      const voiceScale =
        1 +
        breath +
        audioEnergyRef.current * 0.1 +
        (voiceModeRef.current === "listening" ? 0.03 : 0);
      return {
        x: cx0 + X * sc * voiceScale * f,
        y: cy0 - Y * sc * voiceScale * f,
        z: Z,
        f,
      };
    };

    const onDown = (e: PointerEvent) => {
      drag = true;
      lx = e.clientX;
      ly = e.clientY;
      moved = 0;
      cv.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      mx = e.clientX;
      my = e.clientY;
      if (drag) {
        yaw += (e.clientX - lx) * 0.006;
        pit = Math.max(-0.7, Math.min(0.7, pit + (e.clientY - ly) * 0.004));
        moved += Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly);
        lx = e.clientX;
        ly = e.clientY;
      }
    };
    const onUp = () => {
      drag = false;
      if (moved >= 6) return;
      const items = orbitRef.current;
      const loomItem = loomIndex !== null ? items[loomIndex] : undefined;
      const ringItem = ringHovIdx !== null ? items[ringHovIdx] : undefined;
      if (loomHov && loomItem) {
        leafSel = { gl: loomHov.gl, l: loomHov.l };
        onSelectOrbitLoomRef.current({
          orbitItem: loomItem,
          groupLabel: loomHov.gl,
          leafLabel: loomHov.l,
          itemCount: loomHov.n,
        });
      } else if (ringHovIdx !== null && ringItem) {
        if (loomIndex === ringHovIdx) {
          closeLoomRef.current();
        } else {
          loomIndex = ringHovIdx;
          loomT = performance.now();
          leafSel = null;
          onSelectOrbitLoomRef.current({
            orbitItem: ringItem,
            groupLabel: ringItem.branches[0]?.label ?? ringItem.title,
            leafLabel: null,
            itemCount: ringItem.branches.length,
          });
        }
      } else if (hovRegion) {
        onSelectRegionRef.current(hovRegion);
      } else if (loomIndex !== null) {
        closeLoomRef.current();
      } else {
        const rect = cv.getBoundingClientRect();
        const clickX = lx - rect.left;
        const clickY = ly - rect.top;
        if (Math.hypot(clickX - cx0, clickY - cy0) <= sc * 0.92) {
          onClickCoreOrbRef.current?.();
        }
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLoomRef.current();
    };

    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onEsc);

    const drawLabelBox = (
      text: string,
      x: number,
      y: number,
      alpha: number,
    ) => {
      const w = ctx.measureText(text).width;
      ctx.fillStyle = `rgba(${bgRgb},0.84)`;
      ctx.fillRect(x - 4, y - 9, w + 8, 15);
      ctx.fillStyle = `rgba(${fgRgb},${alpha})`;
      ctx.fillText(text, x, y + 3);
      return w;
    };

    const drawStrand = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      p: number,
      al: number,
      w: number,
      now: number,
    ) => {
      if (p <= 0) return;
      for (let s = -1; s <= 1; s++) {
        ctx.beginPath();
        for (let i = 0; i <= 22; i++) {
          const t = (p * i) / 22;
          const q = bz2d(ax, ay, bx, by, t);
          const off =
            s * 3 * Math.sin(t * 3.1416) * Math.sin(t * 10 + s * 2 + now / 900);
          if (i === 0) ctx.moveTo(q[0] + off, q[1]);
          else ctx.lineTo(q[0] + off, q[1]);
        }
        ctx.strokeStyle = `rgba(${fgRgb},${al * (s ? 0.45 : 1)})`;
        ctx.lineWidth = s ? 0.7 : w;
        ctx.stroke();
      }
    };

    let breath = 0;
    let previousState = "";
    let since = 0;
    const badRgb = "248,113,113";
    // Monochrome luminance ramp for all phases; non-decorative error X tick uses --cd-bad.
    const phaseAlpha: Record<string, number> = {
      listening: 0.11,
      thinking: 0.085,
      speaking: 0.1,
      approval: 0.09,
      error: 0.06,
      completed: 0.12,
    };
    let lastTime = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      if (!drag) yaw += spin;

      ctx.clearRect(0, 0, W, H);
      const rc = cv.getBoundingClientRect();
      const hx = mx - rc.left;
      const hy = my - rc.top;
      const rx = sc * 1.62;
      const ry = sc * 1.62;

      const state = cv.parentElement?.dataset.phase ?? "idle";
      if (state !== previousState) {
        previousState = state;
        since = now;
      }
      const cycle = reducedMotion
        ? 0.5
        : (1 + Math.sin(now / (state === "idle" ? 1450 : 370))) / 2;
      breath = reducedMotion ? 0 : cycle * (state === "idle" ? 0.035 : 0.055);
      const haloBase = phaseAlpha[state] ?? 0.047;
      const halo = ctx.createRadialGradient(cx0, cy0, 0, cx0, cy0, sc * 1.35);
      halo.addColorStop(0, `rgba(${fgRgb},${haloBase + 0.03 * cycle})`);
      halo.addColorStop(1, `rgba(${fgRgb},0)`);
      ctx.fillStyle = halo;
      ctx.fillRect(cx0 - sc * 1.35, cy0 - sc * 1.35, sc * 2.7, sc * 2.7);

      // Phase geometry (monochrome Bone Signal shapes + hairline error X tick).
      const phaseT = reducedMotion ? 0.35 : ((now - since) % 1700) / 1700;
      if (state === "idle") {
        ctx.beginPath();
        ctx.arc(cx0, cy0, sc * 1.12, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${fgRgb},0.4)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      } else if (state === "listening") {
        for (const offset of [0, 0.5]) {
          const rt = reducedMotion
            ? 0.25 + offset * 0.5
            : (phaseT + offset) % 1;
          ctx.beginPath();
          ctx.arc(cx0, cy0, sc * (1.02 + rt * 0.46), 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${fgRgb},${0.72 * (1 - rt * 0.78)})`;
          ctx.lineWidth = offset === 0 ? 1.5 : 1;
          ctx.stroke();
        }
      } else if (state === "thinking") {
        const start = reducedMotion ? -Math.PI / 2 : phaseT * Math.PI * 2;
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.arc(cx0, cy0, sc * 1.18, start, start + Math.PI * 1.45);
        ctx.strokeStyle = `rgba(${fgRgb},0.72)`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      } else if (state === "speaking") {
        const tickCount = 24;
        const innerR = sc * 1.1;
        const energyBoost = reducedMotion ? 0.35 : audioEnergyRef.current;
        ctx.strokeStyle = `rgba(${fgRgb},0.7)`;
        ctx.lineWidth = 1.2;
        for (let i = 0; i < tickCount; i++) {
          const a = (i / tickCount) * Math.PI * 2;
          const wave = reducedMotion
            ? 0.5
            : (1 + Math.sin(now / 140 + i * 0.9)) / 2;
          const len = 4 + (energyBoost * 10 + 4) * wave;
          ctx.beginPath();
          ctx.moveTo(cx0 + Math.cos(a) * innerR, cy0 + Math.sin(a) * innerR);
          ctx.lineTo(
            cx0 + Math.cos(a) * (innerR + len),
            cy0 + Math.sin(a) * (innerR + len),
          );
          ctx.stroke();
        }
      } else if (state === "approval") {
        // Static notched diamond frame mirroring the Approval Seam brand mark.
        const d = sc * 1.24;
        const gap = d * 0.18;
        ctx.strokeStyle = `rgba(${fgRgb},0.72)`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(cx0 + gap, cy0 - d + gap);
        ctx.lineTo(cx0 + d, cy0);
        ctx.lineTo(cx0, cy0 + d);
        ctx.lineTo(cx0 - d, cy0);
        ctx.lineTo(cx0, cy0 - d);
        ctx.stroke();
        ctx.fillStyle = `rgba(${fgRgb},0.9)`;
        ctx.fillRect(cx0 + gap * 0.4 - 2, cy0 - d + gap * 0.25 - 2, 4, 4);
      } else if (state === "completed") {
        ctx.beginPath();
        ctx.arc(cx0, cy0, sc * (1.02 + phaseT * 0.42), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${fgRgb},${0.78 * (1 - phaseT)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (state === "error") {
        const er = sc * 1.16;
        const tick = 7;
        ctx.strokeStyle = `rgba(${badRgb},0.82)`;
        ctx.lineWidth = 1.5;
        for (const [sx, sy] of [
          [1, -1],
          [-1, -1],
          [1, 1],
          [-1, 1],
        ] as const) {
          const px = cx0 + sx * er * 0.707;
          const py = cy0 + sy * er * 0.707;
          ctx.beginPath();
          ctx.moveTo(px - tick, py - tick);
          ctx.lineTo(px + tick, py + tick);
          ctx.moveTo(px + tick, py - tick);
          ctx.lineTo(px - tick, py + tick);
          ctx.stroke();
        }
      }

      const count = Math.min(
        12,
        Number(cv.parentElement?.dataset.workers) || 0,
      );
      for (let n = 0; n < count; n++) {
        const angle =
          (reducedMotion ? 0 : now / 2600) + (n * 2 * Math.PI) / count;
        const radius = sc * 1.36;
        ctx.beginPath();
        ctx.arc(
          cx0 + radius * Math.cos(angle),
          cy0 + radius * Math.sin(angle),
          3.4,
          0,
          2 * Math.PI,
        );
        ctx.fillStyle = `rgba(${fgRgb},0.85)`;
        ctx.fill();
      }
      // Outer Orbital Ring
      const items = orbitRef.current;
      ringHovIdx = null;
      ctx.beginPath();
      ctx.ellipse(cx0, cy0, rx, ry, 0, 0, 6.283);
      ctx.strokeStyle = `rgba(${fgRgb},0.14)`;
      ctx.lineWidth = 1;
      ctx.stroke();

      if (items.length > 0) {
        if (loomIndex === null) {
          ringA += dt * (reducedMotion ? 0 : 0.022);
        } else {
          const targetAngle = -Math.PI / 2 - (loomIndex * 6.283) / items.length;
          const delta =
            ((((targetAngle - ringA + Math.PI) % 6.283) + 6.283) % 6.283) -
            Math.PI;
          ringA += delta * Math.min(1, dt * 5);
        }

        ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        items.forEach((item, idx) => {
          const th = ringA + (idx * 6.283) / items.length;
          const x = cx0 + Math.cos(th) * rx;
          const y = cy0 + Math.sin(th) * ry;
          const labelUpper = item.label.toUpperCase();
          const pillW = Math.max(46, ctx.measureText(labelUpper).width + 20);
          const pillH = 22;
          const hovered =
            Math.abs(hx - x) < pillW / 2 + 4 &&
            Math.abs(hy - y) < pillH / 2 + 4;
          if (hovered) ringHovIdx = idx;

          const isActiveOrbit =
            activeOrbitIdsRef.current.has(item.id) ||
            activeToolIdsRef.current.has(item.toolId);
          const isOpen = loomIndex === idx;

          ctx.beginPath();
          ctx.roundRect(x - pillW / 2, y - pillH / 2, pillW, pillH, pillH / 2);
          ctx.fillStyle = isOpen
            ? `rgba(${fgRgb},0.94)`
            : isActiveOrbit
              ? `rgba(${fgRgb},0.18)`
              : `rgba(${bgRgb},0.85)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},${hovered || isOpen || isActiveOrbit ? 0.92 : 0.28})`;
          ctx.lineWidth = isActiveOrbit ? 1.4 : 1;
          ctx.stroke();

          if (isActiveOrbit) {
            const pulseR = 14 + Math.sin(now / 180) * 3;
            ctx.beginPath();
            ctx.roundRect(
              x - pillW / 2 - (pulseR - 12),
              y - pillH / 2 - (pulseR - 12),
              pillW + (pulseR - 12) * 2,
              pillH + (pulseR - 12) * 2,
              pillH,
            );
            ctx.strokeStyle = `rgba(${fgRgb},0.35)`;
            ctx.lineWidth = 1;
            ctx.stroke();
          }

          ctx.fillStyle = isOpen
            ? `rgba(${bgRgb},1)`
            : `rgba(${fgRgb},${hovered || isActiveOrbit ? 1 : 0.78})`;
          ctx.fillText(labelUpper, x, y + 3.2);

          if (hovered && !isOpen) {
            ctx.fillStyle = `rgba(${fgRgb},0.88)`;
            ctx.fillText(item.title.toUpperCase(), x, y - 18);
          }
        });
        ctx.textAlign = "left";
      }

      // Voice-reactive concentric aura ring around center core
      if (voiceModeRef.current !== "idle") {
        const e = audioEnergyRef.current;
        const ringRadius = sc * (1.06 + e * 0.16);
        ctx.beginPath();
        ctx.arc(cx0, cy0, ringRadius, 0, 6.283);
        ctx.strokeStyle = `rgba(${fgRgb},${0.25 + e * 0.55})`;
        ctx.lineWidth = voiceModeRef.current === "listening" ? 1.8 : 1.2;
        ctx.stroke();
      }

      // Latitude rings
      for (let l = -2; l <= 2; l++) {
        const y = l * 0.38;
        const rr = Math.sqrt(1 - y * y) * 1.04;
        ctx.beginPath();
        for (let i = 0; i <= 48; i++) {
          const a = (i / 48) * 6.283;
          const p = project(Math.cos(a) * rr, y * 1.04, Math.sin(a) * rr);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = `rgba(${fgRgb},0.06)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Region decay & ambient neural waves
      regions.forEach((r) => {
        const tg = r.hold > now ? 0.68 : 0;
        if (r.act < tg) r.act = Math.min(tg, r.act + dt * 3);
        else r.act = Math.max(tg, r.act - dt * 0.5);
      });

      if (!reducedMotion && rnd() < dt * 7) {
        queue.push({ i: (rnd() * N) | 0, at: now, amp: 1 });
      }
      for (let k = queue.length - 1; k >= 0; k--) {
        const q = queue[k];
        if (q && q.at <= now) {
          queue.splice(k, 1);
          energy[q.i] = Math.max(energy[q.i] ?? 0, q.amp);
          if (q.amp > 0.3 && queue.length < 260) {
            for (const j of adj[q.i] ?? []) {
              queue.push({ i: j, at: now + 80, amp: q.amp * 0.74 });
            }
          }
        }
      }

      const decay = Math.exp(-dt * 2.6);
      const g = new Float32Array(N);
      const proj: Array<{ x: number; y: number; z: number; f: number }> = [];
      const activeRegs = regions.filter((r) => r.act > 0.03);

      for (let i = 0; i < N; i++) {
        const pt = pts[i];
        if (!pt) continue;
        const nextE = (energy[i] ?? 0) * decay;
        energy[i] = nextE;
        let v = nextE;
        for (const r of activeRegs) {
          const d2 =
            (pt[0] - r.x) ** 2 + (pt[1] - r.y) ** 2 + (pt[2] - r.z) ** 2;
          v += r.act * Math.exp(-d2 / 0.1);
        }
        g[i] = Math.min(1, v);
        proj.push(project(pt[0], pt[1], pt[2]));
      }

      // Base edges + energized edges
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const [a, b] of edges) {
        const pa = proj[a];
        const pb = proj[b];
        if (!pa || !pb) continue;
        if ((g[a] ?? 0) + (g[b] ?? 0) > 0.25) continue;
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.strokeStyle = `rgba(${fgRgb},0.07)`;
      ctx.stroke();

      for (const [a, b] of edges) {
        const pa = proj[a];
        const pb = proj[b];
        if (!pa || !pb) continue;
        const v = ((g[a] ?? 0) + (g[b] ?? 0)) / 2;
        if (v < 0.13) continue;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.strokeStyle = `rgba(${fgRgb},${Math.min(0.8, v)})`;
        ctx.lineWidth = 0.6 + v;
        ctx.stroke();
      }

      // Particles
      for (let i = 0; i < proj.length; i++) {
        const p = proj[i];
        if (!p) continue;
        const dp = (p.z + 1.3) / 2.6;
        const v = g[i] ?? 0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, (0.7 + 1.1 * dp) * p.f + v * 2.6, 0, 6.283);
        ctx.fillStyle = `rgba(${fgRgb},${0.14 + 0.42 * dp + 0.7 * v})`;
        ctx.fill();
      }

      // Live bezier tracts between regions
      for (let k = tracts.length - 1; k >= 0; k--) {
        const t = tracts[k];
        if (!t) continue;
        const age = (now - t.t0) / 1000;
        if (age > 7) {
          tracts.splice(k, 1);
          continue;
        }
        const p = Math.min(1, age / 0.9);
        const fade = age < 1.4 ? 1 : Math.max(0.12, 1 - (age - 1.4) / 4);
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const w = bezierPoint(t.a, t.b, (p * i) / 24);
          const q = project(w[0], w[1], w[2]);
          if (i === 0) ctx.moveTo(q.x, q.y);
          else ctx.lineTo(q.x, q.y);
        }
        ctx.strokeStyle = `rgba(${fgRgb},${0.75 * fade})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        if (p < 1) {
          const head = bezierPoint(t.a, t.b, p);
          const h = project(head[0], head[1], head[2]);
          ctx.beginPath();
          ctx.arc(h.x, h.y, 4.5, 0, 6.283);
          ctx.fillStyle = `rgba(${fgRgb},1)`;
          ctx.fill();
        }
      }

      // Dendritic branches
      for (let k = branches.length - 1; k >= 0; k--) {
        const br = branches[k];
        if (!br) continue;
        const age = (now - br.t0) / 1000;
        if (age > 6) {
          branches.splice(k, 1);
          continue;
        }
        const fade = age < 2 ? 1 : Math.max(0, 1 - (age - 2) / 4);
        for (const sg of br.segs) {
          const pr = Math.max(0, Math.min(1, (age - sg.t) / 0.18));
          if (pr <= 0) continue;
          const a = project(sg.a[0], sg.a[1], sg.a[2]);
          const e = project(
            sg.a[0] + (sg.b[0] - sg.a[0]) * pr,
            sg.a[1] + (sg.b[1] - sg.a[1]) * pr,
            sg.a[2] + (sg.b[2] - sg.a[2]) * pr,
          );
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(e.x, e.y);
          ctx.strokeStyle = `rgba(${fgRgb},${0.8 * fade})`;
          ctx.lineWidth = Math.max(0.6, 2 - sg.dep * 0.45);
          ctx.stroke();
          if (pr >= 1 && sg.dep === 3) {
            ctx.beginPath();
            ctx.arc(e.x, e.y, 2, 0, 6.283);
            ctx.fillStyle = `rgba(${fgRgb},${fade})`;
            ctx.fill();
          }
        }
      }

      // Unfolded Loom Branch Tree
      loomHov = null;
      const openItem = loomIndex !== null ? items[loomIndex] : undefined;
      if (loomIndex !== null && openItem) {
        const item = openItem;
        const age = (now - loomT) / 1000;
        const th = ringA + (loomIndex * 6.283) / items.length;
        const x0 = cx0 + Math.cos(th) * rx;
        const y0 = cy0 + Math.sin(th) * ry;
        const gy = cy0 - rx * 0.34;
        const ly0 = cy0 - rx * 0.02;
        const gap = sc * 1.05;

        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.beginPath();
        ctx.arc(x0, y0, 20, 0, 6.283);
        ctx.strokeStyle = `rgba(${fgRgb},0.9)`;
        ctx.lineWidth = 2;
        ctx.stroke();
        drawLabelBox(item.title.toUpperCase(), x0 + 26, y0 + 1, 1);

        const gxs = item.branches.map(
          (_, i) => cx0 + (i - (item.branches.length - 1) / 2) * gap,
        );
        const firstGx = gxs[0];
        const lastGx = gxs[gxs.length - 1];
        if (
          age > 0.6 &&
          firstGx !== undefined &&
          lastGx !== undefined &&
          gxs.length >= 2
        ) {
          for (let s = 0; s < 2; s++) {
            ctx.beginPath();
            const xa = firstGx - gap * 0.45;
            const xb = lastGx + gap * 0.45;
            const pr = Math.min(1, (age - 0.6) / 0.7);
            for (let i = 0; i <= 40; i++) {
              const x = xa + ((xb - xa) * pr * i) / 40;
              const y = gy + s * 5 + Math.sin(x / 16 + s * 3) * 3;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = `rgba(${fgRgb},0.2)`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }

        item.branches.forEach((group, i) => {
          const gx = gxs[i];
          if (gx === undefined) return;
          const t0 = 0.12 + i * 0.09;
          const p = Math.min(1, Math.max(0, (age - t0) / 0.7));
          const isGroupOn = leafSel?.gl === group.label;
          drawStrand(x0, y0 + 19, gx, gy, p, isGroupOn ? 0.95 : 0.5, 1.5, now);
          if (p > 0) {
            const q = bz2d(x0, y0 + 19, gx, gy, (now / 1500 + i * 0.3) % 1);
            ctx.beginPath();
            ctx.arc(q[0], q[1], 2.2, 0, 6.283);
            ctx.fillStyle = `rgba(${fgRgb},0.9)`;
            ctx.fill();
          }
          if (p < 1) return;
          const hg = Math.hypot(hx - gx, hy - gy) < 15;
          if (hg) loomHov = { gl: group.label, l: null, n: group.items.length };
          ctx.beginPath();
          ctx.arc(gx, gy, hg || isGroupOn ? 9 : 7, 0, 6.283);
          ctx.fillStyle = `rgba(${bgRgb},0.92)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${fgRgb},1)`;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          const gUpper = group.label.toUpperCase();
          drawLabelBox(
            gUpper,
            gx - ctx.measureText(gUpper).width / 2,
            gy - 20,
            1,
          );

          let py = gy + 7;
          group.items.forEach((lf, j) => {
            const ty = ly0 + j * 27;
            const pl = Math.min(
              1,
              Math.max(0, (age - t0 - 0.65 - j * 0.1) / 0.45),
            );
            const isLeafOn = leafSel?.gl === group.label && leafSel?.l === lf;
            drawStrand(
              gx,
              py,
              gx,
              ty,
              pl,
              isLeafOn || isGroupOn ? 0.85 : 0.42,
              1.1,
              now,
            );
            if (pl < 1) return;
            py = ty;
            const w = ctx.measureText(lf).width;
            const hl =
              hx > gx - 10 && hx < gx + 18 + w && hy > ty - 10 && hy < ty + 10;
            if (hl) loomHov = { gl: group.label, l: lf, n: 0 };
            ctx.beginPath();
            ctx.arc(gx, ty, isLeafOn || hl ? 6 : 4, 0, 6.283);
            ctx.fillStyle = `rgba(${fgRgb},${isLeafOn || hl ? 1 : 0.82})`;
            ctx.fill();
            drawLabelBox(lf, gx + 12, ty, isLeafOn || hl ? 1 : 0.82);
          });
        });
      }

      // Region nodes overlay
      hovRegion = null;
      let bestDist = 24;
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const r of regions) {
        const p = project(r.x, r.y, r.z);
        r.px = p.x;
        r.py = p.y;
        r.pz = p.z;
        const d = Math.hypot(p.x - hx, p.y - hy);
        if (d < bestDist && p.z > -0.9) {
          bestDist = d;
          hovRegion = r;
        }
      }

      for (const r of regions) {
        const front = r.pz > -0.3;
        const on =
          r.act > 0.1 || selectedRegionRef.current === r.id || hovRegion === r;
        const al = on ? 1 : front ? 0.45 : 0.14;
        ctx.beginPath();
        ctx.arc(r.px, r.py, on ? 5 : 2.6, 0, 6.283);
        ctx.fillStyle = `rgba(${fgRgb},${al})`;
        ctx.fill();
        if (on) {
          ctx.beginPath();
          ctx.arc(r.px, r.py, 9 + r.act * 7, 0, 6.283);
          ctx.strokeStyle = `rgba(${fgRgb},${0.5 * al})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.fillStyle = `rgba(${fgRgb},${al})`;
        ctx.fillText(r.name.toUpperCase(), r.px + 11, r.py + 3);
      }

      cv.style.cursor =
        hovRegion || ringHovIdx !== null || loomHov
          ? "pointer"
          : drag
            ? "grabbing"
            : "grab";
    };

    const stopLoop = startVisibleSceneLoop(cv, frame, resize);

    return () => {
      stopLoop();
      stopThemeObserver();
      unsub();
      ro?.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onEsc);
      cv.removeEventListener("pointerdown", onDown);
      cv.removeEventListener("pointermove", onMove);
      cv.removeEventListener("pointerup", onUp);
    };
  }, [subscribeSignals, reducedMotion]);

  if (reducedMotion) {
    return (
      <div className="pointer-events-auto absolute inset-0 grid place-items-center">
        <StaticCoreFallback
          state={activeToolIds.size > 0 ? "active" : "idle"}
          onSelect={onClickCoreOrb}
        />
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-label="JARVIS Neural Core interactive 3D sphere and orbital tool map"
      className="absolute inset-0 block size-full touch-none select-none"
    />
  );
});
