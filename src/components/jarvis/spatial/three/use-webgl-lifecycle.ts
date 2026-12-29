"use client";

/**
 * @file use-webgl-lifecycle.ts
 * @description Shared WebGL lifecycle guard for JARVIS Spatial 3D scenes
 *              (Neural Core, Brain Graph, Voice Visualizer).
 *
 *              Enforces PRD performance & resilience rules:
 *              - DPR cap: 1.5 on mobile, 2.0 on desktop
 *              - Pauses rendering when tab is hidden or element is off-screen
 *              - Respects `prefers-reduced-motion: reduce`
 *              - Degrades cleanly on `webglcontextlost` and recovers on restore
 *              - Provides deterministic disposal helper for Three.js objects
 */

import { useEffect, useState, type RefObject } from "react";

export const MOBILE_BREAKPOINT_PX = 768;
export const MOBILE_DPR_CAP = 1.5;
export const DESKTOP_DPR_CAP = 2.0;

/**
 * Pure DPR cap helper shared by scenes and unit tests.
 */
export function computeSafeDpr(
  viewportWidth: number,
  devicePixelRatio: number,
): number {
  const safeRatio =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  const cap =
    viewportWidth < MOBILE_BREAKPOINT_PX ? MOBILE_DPR_CAP : DESKTOP_DPR_CAP;
  return Math.min(safeRatio, cap);
}

export interface WebglLifecycleState {
  dpr: number;
  paused: boolean;
  contextLost: boolean;
  reducedMotion: boolean;
  shouldRenderStatic: boolean;
}

export function useWebglLifecycle(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  containerRef: RefObject<HTMLElement | null>,
): WebglLifecycleState {
  const [dpr, setDpr] = useState(1);
  const [tabHidden, setTabHidden] = useState(false);
  const [offScreen, setOffScreen] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const updateDpr = () => {
      setDpr(computeSafeDpr(window.innerWidth, window.devicePixelRatio || 1));
    };
    updateDpr();
    window.addEventListener("resize", updateDpr);
    return () => window.removeEventListener("resize", updateDpr);
  }, []);

  useEffect(() => {
    const onVisibility = () => setTabHidden(document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setOffScreen(!entry.isIntersecting);
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onLost = (event: Event) => {
      event.preventDefault();
      setContextLost(true);
    };
    const onRestored = () => {
      setContextLost(false);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    };
  }, [canvasRef]);

  return {
    dpr,
    paused: tabHidden || offScreen || contextLost || reducedMotion,
    contextLost,
    reducedMotion,
    shouldRenderStatic: contextLost || reducedMotion,
  };
}
