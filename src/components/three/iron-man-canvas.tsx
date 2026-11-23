"use client";

import { useEffect, useRef } from "react";

import { createSceneController } from "@/components/three/scene-controller";
import { getThreeBridge } from "@/components/three/three-bridge";

export function IronManCanvas() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const controller = createSceneController({
      container,
      bridge: getThreeBridge(),
    });

    return () => {
      controller?.dispose();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      id="gl"
      role="img"
      aria-label="3D Iron Man bust that reacts to your cursor and to scrolling"
      className="pointer-events-none fixed inset-0 z-[var(--z-canvas)] [&_canvas]:block [&_canvas]:h-full [&_canvas]:w-full"
    />
  );
}