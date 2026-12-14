/**
 * @file NeuralBrainCanvas.tsx
 * @description Client-only Three.js monochrome point-cloud brain with 10 anatomical
 *              agent regions, signal tracts, branch bursts, GSAP `useGSAP` motion,
 *              projected clickable HTML region labels, and an orbiting real-artifact ring.
 *
 * @responsibilities
 * - Render deterministic brain point cloud (`THREE.Points`), tracts (`THREE.Line`),
 *   and branch bursts (`THREE.LineSegments`) in `--color-ink`.
 * - Drive brain yaw/pitch via GSAP `quickTo`, region fire pulses via GSAP timeline,
 *   and artifact ring orbit via GSAP tween (respecting `prefersReducedMotion`).
 * - Project 3D region nodes and artifact ring anchors into clickable HTML buttons.
 * - Use `THREE.Timer`, cap DPR at 1.5, pause when hidden, and dispose cleanly.
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import * as THREE from "three";
import type { ArtifactCard } from "@/components/admin/command-center/types";
import { prefersReducedMotion } from "@/lib/reduced-motion";
import {
  BRAIN_REGIONS,
  BRAIN_REGION_BY_ID,
  BRAIN_TRACTS,
  type BrainRegionId,
} from "./region-map";

gsap.registerPlugin(useGSAP);

interface NeuralBrainCanvasProps {
  selectedRegion: BrainRegionId;
  firingRegions: Partial<Record<BrainRegionId, number>>;
  activeJobsCount: number;
  artifacts: ArtifactCard[];
  onSelectRegion: (region: BrainRegionId) => void;
  onSelectArtifact: (artifact: ArtifactCard) => void;
}

/** Deterministic PRNG so the brain point cloud never flickers across renders. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildBrainPositions(): Float32Array {
  const rand = mulberry32(20261214);
  const total = 1100;
  const positions = new Float32Array(total * 3);

  for (let i = 0; i < total; i++) {
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const r = 0.72 + Math.pow(rand(), 0.45) * 0.28;

    let x = Math.sin(phi) * Math.cos(theta) * r;
    let y = Math.cos(phi) * r * 0.78;
    let z = Math.sin(phi) * Math.sin(theta) * r * 1.12;

    // Longitudinal fissure separating left/right hemispheres
    const side = x >= 0 ? 1 : -1;
    x = x * 0.84 + side * 0.09;

    // Cortical fold ripples
    const fold = Math.sin(x * 8.5 + z * 5.2) * Math.cos(y * 7.1) * 0.045;
    x += fold * side;
    y += fold * 0.6;

    if (y < -0.25) {
      x *= 0.82;
      z *= 0.88;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
  }

  return positions;
}

function parseInkRgb(el: HTMLElement | null): [number, number, number] {
  if (!el || typeof window === "undefined") return [235, 231, 223];
  const raw = getComputedStyle(el).getPropertyValue("--color-ink").trim();
  const rgbMatch = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const hash = String.fromCharCode(35);
  if (raw.startsWith(hash) && (raw.length === 7 || raw.length === 4)) {
    const hex = raw.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split("")
            .map((c) => c + c)
            .join("")
        : hex;
    const n = parseInt(full, 16);
    if (!Number.isNaN(n)) {
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  return [235, 231, 223];
}

export function shortArtifactKind(kind: string): string {
  const k = kind.trim().toLowerCase();
  if (k === "micro_app" || k === "app") return "APP";
  if (k === "markdown" || k === "md" || k === "note") return "MD";
  if (k === "report" || k === "brief" || k === "dossier") return "RPT";
  if (k === "html") return "HTM";
  if (k === "json") return "JSN";
  if (k === "pdf") return "PDF";
  return k.slice(0, 3).toUpperCase() || "ART";
}

interface SceneHandles {
  brainGroup: THREE.Group;
  artifactGroup: THREE.Group;
  tractEntries: Array<{
    a: BrainRegionId;
    b: BrainRegionId;
    material: THREE.LineBasicMaterial;
  }>;
  branchMap: Map<
    BrainRegionId,
    { group: THREE.Group; material: THREE.LineBasicMaterial }
  >;
  regionAnchors: Map<BrainRegionId, THREE.Object3D>;
  artifactAnchors: THREE.Object3D[];
}

export function NeuralBrainCanvas({
  selectedRegion,
  firingRegions,
  activeJobsCount,
  artifacts,
  onSelectRegion,
  onSelectArtifact,
}: NeuralBrainCanvasProps) {
  const scopeRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);

  const brainPositions = useMemo(() => buildBrainPositions(), []);
  const visibleArtifacts = useMemo(() => artifacts.slice(0, 12), [artifacts]);

  const [hoveredRegion, setHoveredRegion] = useState<BrainRegionId | null>(
    null,
  );
  const [reducedMotion, setReducedMotion] = useState(() =>
    prefersReducedMotion(),
  );

  const sceneHandlesRef = useRef<SceneHandles | null>(null);
  const regionLabelRefs = useRef<
    Partial<Record<BrainRegionId, HTMLButtonElement | null>>
  >({});
  const artifactLabelRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const targetRotRef = useRef({ x: 0.18, y: -0.45 });
  const quickYawRef = useRef<((v: number) => gsap.core.Tween) | null>(null);
  const quickPitchRef = useRef<((v: number) => gsap.core.Tween) | null>(null);
  const dragRef = useRef({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const reducedMotionRef = useRef(reducedMotion);
  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
  }, [reducedMotion]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Build Three.js scene in useLayoutEffect so sceneHandlesRef is ready before useGSAP
  useLayoutEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return;
    }

    const width = container.clientWidth || 480;
    const height = container.clientHeight || 420;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const [r, g, b] = parseInkRgb(container);
    const inkColor = new THREE.Color().setRGB(r / 255, g / 255, b / 255);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      38,
      width / Math.max(1, height),
      0.1,
      100,
    );
    camera.position.set(0, 0, 3.6);

    const disposables: Array<{ dispose: () => void }> = [];

    // Brain group (rotated by GSAP quickTo)
    const brainGroup = new THREE.Group();
    brainGroup.rotation.set(targetRotRef.current.x, targetRotRef.current.y, 0);
    scene.add(brainGroup);

    // Point cloud
    const cloudGeo = new THREE.BufferGeometry();
    cloudGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(brainPositions, 3),
    );
    const cloudMat = new THREE.PointsMaterial({
      color: inkColor,
      size: 0.03,
      transparent: true,
      opacity: 0.7,
      sizeAttenuation: true,
      depthWrite: false,
    });
    const points = new THREE.Points(cloudGeo, cloudMat);
    brainGroup.add(points);
    disposables.push(cloudGeo, cloudMat);

    // Signal tracts
    const tractEntries: SceneHandles["tractEntries"] = [];
    for (const [aId, bId] of BRAIN_TRACTS) {
      const aReg = BRAIN_REGION_BY_ID[aId];
      const bReg = BRAIN_REGION_BY_ID[bId];
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...aReg.pos),
        new THREE.Vector3(...bReg.pos),
      ]);
      const lineMat = new THREE.LineBasicMaterial({
        color: inkColor,
        transparent: true,
        opacity: 0.18,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      brainGroup.add(line);
      disposables.push(lineGeo, lineMat);
      tractEntries.push({ a: aId, b: bId, material: lineMat });
    }

    // Region anchors + branch bursts
    const regionAnchors = new Map<BrainRegionId, THREE.Object3D>();
    const branchMap = new Map<
      BrainRegionId,
      { group: THREE.Group; material: THREE.LineBasicMaterial }
    >();
    const rand = mulberry32(9911);

    for (const reg of BRAIN_REGIONS) {
      const anchor = new THREE.Object3D();
      anchor.position.set(...reg.pos);
      brainGroup.add(anchor);
      regionAnchors.set(reg.id, anchor);

      const branchGroup = new THREE.Group();
      branchGroup.position.set(...reg.pos);
      const segPts: THREE.Vector3[] = [];
      for (let k = 0; k < 5; k++) {
        const theta = (k / 5) * Math.PI * 2 + rand() * 0.5;
        const phi = (rand() - 0.5) * Math.PI * 0.6;
        const len = 0.14 + rand() * 0.08;
        segPts.push(
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(
            Math.cos(theta) * Math.cos(phi) * len,
            Math.sin(phi) * len,
            Math.sin(theta) * Math.cos(phi) * len,
          ),
        );
      }
      const branchGeo = new THREE.BufferGeometry().setFromPoints(segPts);
      const branchMat = new THREE.LineBasicMaterial({
        color: inkColor,
        transparent: true,
        opacity: 0.22,
      });
      const segments = new THREE.LineSegments(branchGeo, branchMat);
      branchGroup.add(segments);
      brainGroup.add(branchGroup);
      disposables.push(branchGeo, branchMat);
      branchMap.set(reg.id, { group: branchGroup, material: branchMat });
    }

    // Artifact ring group (orbited by GSAP)
    const artifactGroup = new THREE.Group();
    artifactGroup.rotation.x = 0.26;
    scene.add(artifactGroup);

    const ringPts: THREE.Vector3[] = [];
    const ringRadius = 1.48;
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      ringPts.push(
        new THREE.Vector3(
          Math.cos(a) * ringRadius,
          0,
          Math.sin(a) * ringRadius,
        ),
      );
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    const ringMat = new THREE.LineBasicMaterial({
      color: inkColor,
      transparent: true,
      opacity: 0.16,
    });
    const ringLoop = new THREE.LineLoop(ringGeo, ringMat);
    artifactGroup.add(ringLoop);
    disposables.push(ringGeo, ringMat);

    const artifactAnchors: THREE.Object3D[] = [];
    const count = Math.max(1, visibleArtifacts.length);
    for (let i = 0; i < visibleArtifacts.length; i++) {
      const angle = (i / count) * Math.PI * 2;
      const anchor = new THREE.Object3D();
      anchor.position.set(
        Math.cos(angle) * ringRadius,
        0,
        Math.sin(angle) * ringRadius,
      );
      artifactGroup.add(anchor);
      artifactAnchors.push(anchor);
    }

    sceneHandlesRef.current = {
      brainGroup,
      artifactGroup,
      tractEntries,
      branchMap,
      regionAnchors,
      artifactAnchors,
    };

    const handleResize = () => {
      const w = container.clientWidth || 480;
      const h = container.clientHeight || 420;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(handleResize);
    ro.observe(container);

    const timer = new THREE.Timer();
    timer.connect(document);

    let disposed = false;
    let paused = document.hidden;
    let rafId = 0;
    const projVec = new THREE.Vector3();
    const lastPlacement = new Map<string, string>();

    const placeLabel = (
      key: string,
      el: HTMLElement,
      sx: number,
      sy: number,
      opacity: string,
    ) => {
      const sig = `${sx | 0}:${sy | 0}:${opacity}`;
      if (lastPlacement.get(key) === sig) return;
      lastPlacement.set(key, sig);
      el.style.transform = `translate3d(${sx | 0}px, ${sy | 0}px, 0) translate(-50%, -50%)`;
      el.style.opacity = opacity;
    };

    const animate = (now: number) => {
      if (disposed || paused) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(animate);
      timer.update(now);
      const dt = Math.min(0.05, timer.getDelta());

      if (!dragRef.current.active && !reducedMotionRef.current) {
        brainGroup.rotation.y += dt * 0.12;
        targetRotRef.current.y = brainGroup.rotation.y;
        targetRotRef.current.x = brainGroup.rotation.x;
      }

      renderer.render(scene, camera);

      const cw = container.clientWidth || 480;
      const ch = container.clientHeight || 420;

      for (const reg of BRAIN_REGIONS) {
        const anchor = regionAnchors.get(reg.id);
        const btn = regionLabelRefs.current[reg.id];
        if (!anchor || !btn) continue;
        anchor.getWorldPosition(projVec);
        projVec.project(camera);
        const sx = (projVec.x * 0.5 + 0.5) * cw;
        const sy = (-projVec.y * 0.5 + 0.5) * ch;
        const opacity =
          projVec.z > 1 ? "0.25" : projVec.z < 0.86 ? "1" : "0.65";
        placeLabel(reg.id, btn, sx, sy, opacity);
      }

      for (let i = 0; i < artifactAnchors.length; i++) {
        const anchor = artifactAnchors[i];
        const btn = artifactLabelRefs.current[i];
        if (!anchor || !btn) continue;
        anchor.getWorldPosition(projVec);
        projVec.project(camera);
        const sx = (projVec.x * 0.5 + 0.5) * cw;
        const sy = (-projVec.y * 0.5 + 0.5) * ch;
        placeLabel(`art-${i}`, btn, sx, sy, projVec.z < 0.9 ? "0.95" : "0.5");
      }
    };

    const syncVisibility = () => {
      paused = document.hidden;
      if (paused) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!disposed && rafId === 0) {
        rafId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener("visibilitychange", syncVisibility);

    if (!paused) {
      rafId = requestAnimationFrame(animate);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", syncVisibility);
      ro.disconnect();
      timer.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneHandlesRef.current = null;
    };
  }, [brainPositions, visibleArtifacts.length]);

  // GSAP quickTo for brain yaw/pitch + continuous artifact ring orbit
  useGSAP(
    () => {
      const handles = sceneHandlesRef.current;
      if (!handles) return;

      quickYawRef.current = gsap.quickTo(handles.brainGroup.rotation, "y", {
        duration: 0.35,
        ease: "power2.out",
      });
      quickPitchRef.current = gsap.quickTo(handles.brainGroup.rotation, "x", {
        duration: 0.35,
        ease: "power2.out",
      });

      if (!reducedMotion) {
        gsap.to(handles.artifactGroup.rotation, {
          y: Math.PI * 2,
          duration: 48,
          repeat: -1,
          ease: "none",
        });
      }
    },
    {
      scope: scopeRef,
      dependencies: [brainPositions, visibleArtifacts.length, reducedMotion],
      revertOnUpdate: true,
    },
  );

  // GSAP timeline when firingRegions updates: pulse connected tracts & branch scale
  useGSAP(
    () => {
      const handles = sceneHandlesRef.current;
      if (!handles) return;

      const now = Date.now();
      const activeIds = new Set<BrainRegionId>();
      for (const [id, ts] of Object.entries(firingRegions)) {
        if (ts && now - ts < 3200) {
          activeIds.add(id as BrainRegionId);
        }
      }
      if (activeJobsCount > 0) {
        activeIds.add("tools");
      }
      if (activeIds.size === 0) return;

      const tl = gsap.timeline();
      for (const id of activeIds) {
        const branch = handles.branchMap.get(id);
        if (branch) {
          tl.fromTo(
            branch.group.scale,
            { x: 0.6, y: 0.6, z: 0.6 },
            {
              x: 1.5,
              y: 1.5,
              z: 1.5,
              duration: 0.32,
              yoyo: true,
              repeat: 1,
              ease: "power2.out",
            },
            0,
          );
          tl.fromTo(
            branch.material,
            { opacity: 0.9 },
            { opacity: 0.22, duration: 0.75, ease: "power2.out" },
            0,
          );
        }
      }

      for (const tract of handles.tractEntries) {
        if (activeIds.has(tract.a) || activeIds.has(tract.b)) {
          tl.fromTo(
            tract.material,
            { opacity: 0.85 },
            { opacity: 0.18, duration: 0.85, ease: "power2.out" },
            0,
          );
        }
      }
    },
    {
      scope: scopeRef,
      dependencies: [firingRegions, activeJobsCount, visibleArtifacts.length],
      revertOnUpdate: true,
    },
  );

  return (
    <div
      ref={scopeRef}
      className="relative size-full min-h-72 overflow-hidden select-none"
    >
      {/* WebGL Canvas mount + drag surface */}
      <div
        ref={mountRef}
        role="img"
        aria-label="Neural Core 3D interactive brain"
        className="size-full cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={(e) => {
          dragRef.current = {
            active: true,
            lastX: e.clientX,
            lastY: e.clientY,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return;
          const dx = e.clientX - dragRef.current.lastX;
          const dy = e.clientY - dragRef.current.lastY;
          dragRef.current.lastX = e.clientX;
          dragRef.current.lastY = e.clientY;
          targetRotRef.current.y += dx * 0.008;
          targetRotRef.current.x = Math.max(
            -1.1,
            Math.min(1.1, targetRotRef.current.x + dy * 0.008),
          );
          quickYawRef.current?.(targetRotRef.current.y);
          quickPitchRef.current?.(targetRotRef.current.x);
        }}
        onPointerUp={(e) => {
          dragRef.current.active = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
      />

      {/* Projected clickable 3D region labels */}
      <div
        aria-label="Brain regions"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        {BRAIN_REGIONS.map((reg) => {
          const isSelected = reg.id === selectedRegion;
          const isFiring = Boolean(firingRegions[reg.id]);
          return (
            <button
              key={reg.id}
              ref={(el) => {
                regionLabelRefs.current[reg.id] = el;
              }}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelectRegion(reg.id)}
              onMouseEnter={() => setHoveredRegion(reg.id)}
              onMouseLeave={() => setHoveredRegion(null)}
              className={`pointer-events-auto absolute top-0 left-0 rounded-sm border px-1.5 py-0.5 font-mono text-3xs tracking-wide uppercase transition-colors ${
                isSelected
                  ? "border-ink bg-ink text-bg"
                  : isFiring
                    ? "border-line-strong bg-surface text-ink"
                    : "border-line bg-surface/85 text-ink-soft hover:text-ink"
              }`}
            >
              {reg.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Projected orbiting real-artifact ring badges */}
      {visibleArtifacts.length > 0 ? (
        <div
          aria-label="Artifact ring"
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          {visibleArtifacts.map((art, idx) => (
            <button
              key={art.id}
              ref={(el) => {
                artifactLabelRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => onSelectArtifact(art)}
              title={`${art.title} (${art.kind})`}
              className="pointer-events-auto absolute top-0 left-0 flex items-center gap-1 rounded-sm border border-line bg-surface/90 px-1.5 py-0.5 font-mono text-3xs text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
            >
              <span className="border-r border-line pr-1 text-ink">
                {shortArtifactKind(art.kind)}
              </span>
              <span className="max-w-24 truncate">{art.title}</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Hover region readout */}
      {hoveredRegion ? (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-sm border border-line bg-surface/95 px-2.5 py-1 font-mono text-3xs tracking-wider text-ink uppercase">
          {BRAIN_REGION_BY_ID[hoveredRegion].label} ·{" "}
          {BRAIN_REGION_BY_ID[hoveredRegion].anatomy}
        </div>
      ) : null}
    </div>
  );
}
