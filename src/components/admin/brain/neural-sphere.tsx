/**
 * @file neural-sphere.tsx
 * @description Monochrome 2D canvas neural sphere — memory map for /admin/brain.
 *              Ported from reference jarvis-brain-rag.html (projection, edges, retrieval marks).
 *
 * @usedBy src/components/admin/brain/brain-page-client.tsx
 */

"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";
import type { BrainPersonaRuleEntry } from "./knowledge-uploader";

export const SPHERE_CATEGORY_KEYS = [
  "career",
  "skills",
  "finance",
  "habits",
  "goals",
  "persona",
  "vault",
  "resume",
  "projects",
] as const;

export type SphereCategoryKey = (typeof SPHERE_CATEGORY_KEYS)[number];

export interface RetrievalCanvasMarks {
  vectorMemoryIds: string[];
  lexicalMemoryIds: string[];
  kept: Array<{ memoryId: string; similarity: number; title: string }>;
  selectedMemoryId?: string | null;
}

export interface NeuralSphereApi {
  applyRetrievalMarks: (marks: RetrievalCanvasMarks) => void;
  clearMarks: () => void;
}

interface NeuralSphereProps {
  memories: KnowledgeMemoryItem[];
  profile: UserProfileSnapshot;
  rules: BrainPersonaRuleEntry[];
  searchQuery: string;
  view: "owner" | "recruiter";
  hiddenCategories: ReadonlySet<string>;
  onParticleClick: (memory: KnowledgeMemoryItem) => void;
  reducedMotion: boolean;
}

const CATS_RAW: Record<SphereCategoryKey, [number, number, number]> = {
  career: [0.2, 0.5, 0.84],
  skills: [-0.7, 0.45, 0.55],
  finance: [0.9, 0.2, -0.35],
  habits: [-0.9, -0.2, 0.4],
  goals: [0.5, -0.7, 0.5],
  persona: [0, 0.95, -0.3],
  vault: [-0.3, -0.85, -0.45],
  resume: [0.75, 0.5, 0.4],
  projects: [-0.35, 0.1, -0.93],
};

function normalizeVec(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const CATS: Record<SphereCategoryKey, [number, number, number]> =
  Object.fromEntries(
    SPHERE_CATEGORY_KEYS.map((k) => [k, normalizeVec(CATS_RAW[k])]),
  ) as Record<SphereCategoryKey, [number, number, number]>;

function mapMemoryCategory(category: string): SphereCategoryKey {
  switch (category) {
    case "career":
      return "career";
    case "finance":
      return "finance";
    case "habit":
      return "habits";
    case "venture":
      return "projects";
    default:
      return "persona";
  }
}

function deterministicRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function pulse(
  sim: { en: number[]; adj: number[][] },
  index: number,
  amplitude: number,
) {
  sim.en[index] = Math.max(sim.en[index] ?? 0, amplitude);
  if (amplitude > 0.25) {
    sim.adj[index]?.forEach((neighbor) => {
      pulse(sim, neighbor, amplitude * 0.6);
    });
  }
}

function categoryAt(sim: { PC: number[] }, index: number) {
  return sim.PC[index] ?? 0;
}

interface ChunkMeta {
  id: string;
  title: string;
  body: string;
  cat: SphereCategoryKey;
  pub: boolean;
}

interface MarkEntry {
  k: "v" | "l" | "d" | "k" | "s";
  particleIndex: number;
  t0: number;
  sc?: number;
  title?: string;
}

function readInkRgb(): string {
  if (typeof document === "undefined") return "233,233,231";
  const el = document.querySelector(".admin-command-deck");
  const target = el ?? document.documentElement;
  const ink = getComputedStyle(target).getPropertyValue("--cd-text").trim();
  if (!ink) return "233,233,231";
  const probe = document.createElement("span");
  probe.style.color = ink;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const m = resolved.match(/\d+/g);
  if (!m || m.length < 3) return "233,233,231";
  return `${m[0]},${m[1]},${m[2]}`;
}

export function NeuralSphere({
  memories,
  profile: _profile,
  rules: _rules,
  searchQuery,
  view,
  hiddenCategories,
  onParticleClick,
  reducedMotion,
}: NeuralSphereProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const chunks = useMemo<ChunkMeta[]>(() => {
    return memories
      .filter((m) => m.isActive)
      .map((m) => {
        const snippet = m.content.trim();
        const title =
          snippet.length > 48 ? `${snippet.slice(0, 47)}…` : snippet;
        return {
          id: m.id,
          title,
          body: snippet,
          cat: mapMemoryCategory(m.category),
          pub: Boolean(m.isPublic),
        };
      });
  }, [memories]);

  const memoryById = useMemo(
    () => new Map(memories.map((m) => [m.id, m])),
    [memories],
  );

  const simRef = useRef<{
    PX: number[];
    PY: number[];
    PZ: number[];
    PC: number[];
    PP: number[];
    PH: number[];
    en: number[];
    E: [number, number][];
    adj: number[][];
    ANC: number[];
    memoryIdByParticle: Map<string, number>;
    chunkByParticle: Map<number, number>;
    yaw: number;
    pitch: number;
    drag: number;
    lx: number;
    ly: number;
    mv: number;
    mx: number;
    my: number;
    hovC: number;
    marks: MarkEntry[];
    flt: string;
    view: "owner" | "recruiter";
    off: Set<string>;
    rgb: string;
    W: number;
    H: number;
    cx0: number;
    cy0: number;
    sc: number;
    raf: number;
    last: number;
  } | null>(null);

  const buildSimulation = useCallback(() => {
    const rnd = deterministicRng(11);
    const PX: number[] = [];
    const PY: number[] = [];
    const PZ: number[] = [];
    const PC: number[] = [];
    const PP: number[] = [];
    const PH: number[] = [];
    const en: number[] = [];
    const memoryIdByParticle = new Map<string, number>();
    const chunkByParticle = new Map<number, number>();

    const addPt = (
      x: number,
      y: number,
      z: number,
      c: number,
      p: number,
      h: number,
    ) => {
      PX.push(x);
      PY.push(y);
      PZ.push(z);
      PC.push(c);
      PP.push(p);
      PH.push(h);
      en.push(0);
    };

    for (let k = 0; k < 1000; k++) {
      const u = rnd() * 2 - 1;
      const t = rnd() * 6.283;
      const r2 = Math.sqrt(1 - u * u);
      const d: [number, number, number] = [
        r2 * Math.cos(t),
        u,
        r2 * Math.sin(t),
      ];
      const sh = rnd() < 0.8;
      const r = sh ? 0.95 + 0.05 * rnd() : 0.3 + 0.6 * Math.cbrt(rnd());
      let best = -1;
      let bi = 0;
      SPHERE_CATEGORY_KEYS.forEach((name, i) => {
        const v = CATS[name];
        const q = v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
        if (q > best) {
          best = q;
          bi = i;
        }
      });
      addPt(d[0] * r, d[1] * r, d[2] * r, bi, rnd() < 0.3 ? 1 : 0, -1);
    }

    const ANC: number[] = [];
    const nrm = (v: [number, number, number]): [number, number, number] => {
      const l = Math.hypot(...v) || 1;
      return [v[0] / l, v[1] / l, v[2] / l];
    };

    chunks.forEach((c, i) => {
      const base = CATS[c.cat];
      const d = nrm(
        base.map((x) => x + (rnd() - 0.5) * 0.6) as [number, number, number],
      );
      ANC.push(PX.length);
      const idx = PX.length;
      addPt(
        d[0],
        d[1],
        d[2],
        SPHERE_CATEGORY_KEYS.indexOf(c.cat),
        c.pub ? 1 : 0,
        i,
      );
      memoryIdByParticle.set(c.id, idx);
      chunkByParticle.set(idx, i);
    });

    const E: [number, number][] = [];
    const adj = PX.map(() => [] as number[]);
    for (let i = 0; i < PX.length; i++) {
      const bucket: Array<[number, number]> = [];
      for (let j = 0; j < PX.length; j++) {
        if (j === i) continue;
        const dist = Math.hypot(
          PX[i]! - PX[j]!,
          PY[i]! - PY[j]!,
          PZ[i]! - PZ[j]!,
        );
        if (dist < 0.2) bucket.push([dist, j]);
      }
      bucket.sort((a, b) => a[0] - b[0]);
      bucket.slice(0, 3).forEach(([, j]) => {
        E.push([i, j]);
        adj[i]!.push(j);
        adj[j]!.push(i);
      });
    }

    return {
      PX,
      PY,
      PZ,
      PC,
      PP,
      PH,
      en,
      E,
      adj,
      ANC,
      memoryIdByParticle,
      chunkByParticle,
      yaw: 0.5,
      pitch: 0.15,
      drag: 0,
      lx: 0,
      ly: 0,
      mv: 0,
      mx: -1,
      my: -1,
      hovC: -1,
      marks: [] as MarkEntry[],
      flt: "",
      view: "owner" as const,
      off: new Set<string>(),
      rgb: readInkRgb(),
      W: 0,
      H: 0,
      cx0: 0,
      cy0: 0,
      sc: 0,
      raf: 0,
      last: performance.now(),
    };
  }, [chunks]);

  const project = useCallback(
    (
      sim: NonNullable<typeof simRef.current>,
      x: number,
      y: number,
      z: number,
    ) => {
      const c = Math.cos(sim.yaw);
      const s = Math.sin(sim.yaw);
      const X = x * c + z * s;
      let Z = -x * s + z * c;
      const cp = Math.cos(sim.pitch);
      const sp = Math.sin(sim.pitch);
      const Y = y * cp - Z * sp;
      Z = y * sp + Z * cp;
      const f = 1 / (1 - Z * 0.22);
      return {
        x: sim.cx0 + X * sim.sc * f,
        y: sim.cy0 - Y * sim.sc * f,
        z: Z,
        f,
      };
    },
    [],
  );

  const resize = useCallback(
    (sim: NonNullable<typeof simRef.current>, cv: HTMLCanvasElement) => {
      const d = Math.min(window.devicePixelRatio || 1, 2);
      const W = cv.clientWidth;
      const H = cv.clientHeight;
      cv.width = Math.max(1, Math.floor(W * d));
      cv.height = Math.max(1, Math.floor(H * d));
      const ctx = cv.getContext("2d");
      if (ctx) ctx.setTransform(d, 0, 0, d, 0, 0);
      sim.W = W;
      sim.H = H;
      sim.cx0 = W / 2;
      sim.cy0 = H / 2 + 10;
      sim.sc = Math.min(W, H) * 0.34;
      sim.rgb = readInkRgb();
    },
    [],
  );

  const vis = useCallback(
    (sim: NonNullable<typeof simRef.current>, i: number) => {
      const cat = SPHERE_CATEGORY_KEYS[categoryAt(sim, i)] ?? "persona";
      if (sim.off.has(cat)) return 0.07;
      if (sim.view === "recruiter" && sim.PP[i] === 0) return 0.05;
      if (sim.flt) {
        const chIdx = sim.PH[i] ?? -1;
        const ch = chIdx >= 0 ? chunks[chIdx] : null;
        const hay = (ch ? `${ch.title} ${ch.body}` : cat).toLowerCase();
        return hay.includes(sim.flt) ? 1 : 0.08;
      }
      return 1;
    },
    [chunks],
  );

  const frame = useCallback(
    function drawFrame(now: number) {
      const sim = simRef.current;
      const cv = canvasRef.current;
      if (!sim || !cv) return;
      const ctx = cv.getContext("2d");
      if (!ctx) return;

      const dt = Math.min(0.05, (now - sim.last) / 1000);
      sim.last = now;
      if (!reducedMotion && !sim.drag) sim.yaw += dt * 0.0014;

      const rnd = deterministicRng(Math.floor(now) % 100000);
      ctx.clearRect(0, 0, sim.W, sim.H);

      if (!reducedMotion && rnd() < dt * 5) {
        const idx = Math.floor(rnd() * sim.PX.length) | 0;
        pulse(sim, idx, 0.5);
      }

      const N = sim.PX.length;
      const P = new Array(N);
      const dec = Math.exp(-dt * 1.6);
      for (let i = 0; i < N; i++) {
        sim.en[i] = (sim.en[i] ?? 0) * dec;
        P[i] = project(sim, sim.PX[i]!, sim.PY[i]!, sim.PZ[i]!);
      }

      const { rgb } = sim;
      ctx.beginPath();
      for (const [a, b] of sim.E) {
        ctx.moveTo(P[a]!.x, P[a]!.y);
        ctx.lineTo(P[b]!.x, P[b]!.y);
      }
      ctx.strokeStyle = `rgba(${rgb},0.05)`;
      ctx.lineWidth = 0.6;
      ctx.stroke();

      for (const [a, b] of sim.E) {
        const v = ((sim.en[a] ?? 0) + (sim.en[b] ?? 0)) / 2;
        if (v < 0.12) continue;
        ctx.beginPath();
        ctx.moveTo(P[a]!.x, P[a]!.y);
        ctx.lineTo(P[b]!.x, P[b]!.y);
        ctx.strokeStyle = `rgba(${rgb},${Math.min(0.7, v)})`;
        ctx.lineWidth = 0.6 + v;
        ctx.stroke();
      }

      for (let i = 0; i < N; i++) {
        const p = P[i]!;
        const dp = (p.z + 1.3) / 2.6;
        const v = vis(sim, i);
        const e = sim.en[i] ?? 0;
        const rad = (0.8 + 1.1 * dp) * p.f + e * 2.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, 6.283);
        if (sim.PP[i]) {
          ctx.strokeStyle = `rgba(${rgb},${(0.25 + 0.5 * dp + e) * v})`;
          ctx.lineWidth = 0.9;
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(${rgb},${(0.12 + 0.4 * dp + 0.7 * e) * v})`;
          ctx.fill();
        }
      }

      const cc = project(sim, 0, 0, 0);
      const k0 = reducedMotion ? 1 : 1 + 0.15 * Math.sin(now / 300);
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, 5 * k0, 0, 6.283);
      ctx.strokeStyle = `rgba(${rgb},0.8)`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = `rgba(${rgb},0.9)`;
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, 2, 0, 6.283);
      ctx.fill();

      ctx.font = "9.5px ui-monospace, Menlo, monospace";
      ctx.textAlign = "center";
      SPHERE_CATEGORY_KEYS.forEach((c) => {
        const v = CATS[c];
        const p = project(sim, v[0] * 1.18, v[1] * 1.18, v[2] * 1.18);
        if (p.z > -0.1 && !sim.off.has(c)) {
          ctx.fillStyle = `rgba(${rgb},${0.2 + 0.3 * (p.z + 0.1)})`;
          ctx.fillText(c.toUpperCase(), p.x, p.y);
        }
      });

      ctx.textAlign = "left";
      sim.hovC = -1;
      let bd = 14;
      sim.ANC.forEach((a, i) => {
        if (sim.PH[a]! < 0) return;
        const p = P[a]!;
        const d = Math.hypot(p.x - sim.mx, p.y - sim.my);
        if (d < bd && p.z > -0.5 && vis(sim, a) > 0.5) {
          bd = d;
          sim.hovC = i;
        }
      });

      for (let k = sim.marks.length - 1; k >= 0; k--) {
        const m = sim.marks[k]!;
        const p = P[m.particleIndex]!;
        const age = (now - m.t0) / 1000;
        if (age < 0) continue;
        const a = Math.min(1, age / 0.5);
        if (m.k === "v") {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 7 + 2 * Math.sin(now / 200), 0, 6.283);
          ctx.strokeStyle = `rgba(${rgb},${0.5 * a})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        } else if (m.k === "l") {
          ctx.strokeStyle = `rgba(${rgb},${0.5 * a})`;
          ctx.lineWidth = 1;
          ctx.strokeRect(p.x - 6, p.y - 6, 12, 12);
        } else if (m.k === "d") {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5, 0, 6.283);
          ctx.strokeStyle = `rgba(${rgb},0.15)`;
          ctx.stroke();
        } else if (m.k === "k" || m.k === "s") {
          const q = Math.min(1, age / 0.7);
          ctx.beginPath();
          ctx.moveTo(cc.x, cc.y);
          ctx.lineTo(cc.x + (p.x - cc.x) * q, cc.y + (p.y - cc.y) * q);
          ctx.strokeStyle = `rgba(${rgb},0.7)`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 9, 0, 6.283);
          ctx.fillStyle = `rgba(${rgb},0.15)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${rgb},1)`;
          ctx.stroke();
          const label =
            (m.title ?? "") +
            (m.sc !== undefined ? `  ${m.sc.toFixed(2)}` : "");
          if (label.trim()) {
            ctx.fillStyle = `rgba(${rgb},1)`;
            ctx.fillText(label, p.x + 14, p.y + 3);
          }
        }
      }

      if (
        sim.hovC >= 0 &&
        !sim.marks.some((m) => m.particleIndex === sim.ANC[sim.hovC]!)
      ) {
        const p = P[sim.ANC[sim.hovC]!]!;
        const ch = chunks[sim.hovC];
        if (ch) {
          ctx.fillStyle = `rgba(${rgb},1)`;
          ctx.fillText(ch.title, p.x + 10, p.y + 3);
        }
      }

      cv.style.cursor =
        sim.hovC >= 0 ? "pointer" : sim.drag ? "grabbing" : "grab";
      sim.raf = requestAnimationFrame(drawFrame);
    },
    [chunks, project, reducedMotion, vis],
  );

  useEffect(() => {
    simRef.current = buildSimulation();
    const sim = simRef.current;
    const cv = canvasRef.current;
    if (!cv || !sim) return;
    resize(sim, cv);
    sim.raf = requestAnimationFrame(frame);

    const onResize = () => {
      if (simRef.current && canvasRef.current) {
        resize(simRef.current, canvasRef.current);
      }
    };
    window.addEventListener("resize", onResize);

    const onPointerDown = (e: PointerEvent) => {
      sim.drag = 1;
      sim.lx = e.clientX;
      sim.ly = e.clientY;
      sim.mv = 0;
      cv.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      sim.mx = e.clientX - r.left;
      sim.my = e.clientY - r.top;
      if (sim.drag) {
        sim.yaw += (e.clientX - sim.lx) * 0.006;
        sim.pitch = Math.max(
          -0.8,
          Math.min(0.8, sim.pitch + (e.clientY - sim.ly) * 0.004),
        );
        sim.mv += Math.abs(e.clientX - sim.lx) + Math.abs(e.clientY - sim.ly);
        sim.lx = e.clientX;
        sim.ly = e.clientY;
      }
    };
    const onPointerUp = () => {
      const wasDrag = sim.drag;
      sim.drag = 0;
      if (wasDrag && sim.mv < 5 && sim.hovC >= 0) {
        const ch = chunks[sim.hovC];
        const mem = ch ? memoryById.get(ch.id) : undefined;
        if (mem) onParticleClick(mem);
      }
    };

    cv.addEventListener("pointerdown", onPointerDown);
    cv.addEventListener("pointermove", onPointerMove);
    cv.addEventListener("pointerup", onPointerUp);
    cv.addEventListener("pointercancel", onPointerUp);

    return () => {
      cancelAnimationFrame(sim.raf);
      window.removeEventListener("resize", onResize);
      cv.removeEventListener("pointerdown", onPointerDown);
      cv.removeEventListener("pointermove", onPointerMove);
      cv.removeEventListener("pointerup", onPointerUp);
      cv.removeEventListener("pointercancel", onPointerUp);
    };
  }, [buildSimulation, frame, resize, chunks, memoryById, onParticleClick]);

  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.flt = searchQuery.trim().toLowerCase();
  }, [searchQuery]);

  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.view = view;
  }, [view]);

  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.off = new Set(hiddenCategories);
  }, [hiddenCategories]);

  const applyRetrievalMarks = useCallback((marks: RetrievalCanvasMarks) => {
    const sim = simRef.current;
    if (!sim) return;
    sim.marks = [];
    const t0 = performance.now();

    const addForId = (id: string, k: MarkEntry["k"], delay = 0) => {
      const idx = sim.memoryIdByParticle.get(id);
      if (idx === undefined) return;
      sim.marks.push({
        k,
        particleIndex: idx,
        t0: t0 + delay,
      });
      pulse(sim, idx, 0.8);
    };

    marks.vectorMemoryIds.forEach((id) => addForId(id, "v"));
    marks.lexicalMemoryIds.forEach((id) => addForId(id, "l"));

    marks.kept.forEach((row, n) => {
      const idx = sim.memoryIdByParticle.get(row.memoryId);
      if (idx === undefined) return;
      sim.marks.push({
        k: "k",
        particleIndex: idx,
        t0: t0 + n * 120,
        sc: row.similarity,
        title: row.title,
      });
      pulse(sim, idx, 1);
    });

    if (marks.selectedMemoryId) {
      const idx = sim.memoryIdByParticle.get(marks.selectedMemoryId);
      if (idx !== undefined) {
        sim.marks.push({
          k: "s",
          particleIndex: idx,
          t0: t0,
        });
      }
    }
  }, []);

  const clearMarks = useCallback(() => {
    const sim = simRef.current;
    if (sim) sim.marks = [];
  }, []);

  useEffect(() => {
    (
      window as Window & { __NEURAL_SPHERE__?: NeuralSphereApi }
    ).__NEURAL_SPHERE__ = {
      applyRetrievalMarks,
      clearMarks,
    };
    return () => {
      delete (window as Window & { __NEURAL_SPHERE__?: unknown })
        .__NEURAL_SPHERE__;
    };
  }, [applyRetrievalMarks, clearMarks]);

  return (
    <div ref={containerRef} className="absolute inset-0 min-h-0">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full touch-none"
        aria-label="JARVIS neural knowledge sphere — drag to rotate, click a chunk to inspect"
      />
    </div>
  );
}
