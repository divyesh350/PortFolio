"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useRef } from "react";

import { getThreeBridge } from "@/components/three/three-bridge";
import { prefersReducedMotion } from "@/lib/reduced-motion";

interface BootPreloaderProps {
  onComplete?: () => void;
}

export function BootPreloader({ onComplete }: BootPreloaderProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pctRef = useRef<HTMLSpanElement | null>(null);
  const ringRef = useRef<SVGCircleElement | null>(null);

  useGSAP(() => {
    const root = rootRef.current;
    const pct = pctRef.current;
    const ring = ringRef.current;

    if (!root || !pct || !ring) {
      return;
    }

    if (prefersReducedMotion()) {
      root.style.display = "none";
      onComplete?.();
      return;
    }

    const progress = { value: 0 };

    gsap
      .timeline()
      .to(progress, {
        value: 100,
        duration: 1.8,
        ease: "power2.inOut",
        onUpdate() {
          pct.textContent = String(Math.round(progress.value));
          ring.style.strokeDashoffset = String(
            327 * (1 - progress.value / 100),
          );
        },
      })
      .add(() => {
        getThreeBridge().resetClock();
      })
      .to(root, { yPercent: -100, duration: 1, ease: "expo.inOut" })
      .add(() => onComplete?.());
  }, [onComplete]);

  return (
    <div
      ref={rootRef}
      id="boot"
      aria-hidden="true"
      className="fixed inset-0 z-(--z-boot) grid place-items-center bg-bg pointer-events-none"
    >
      <svg
        viewBox="0 0 120 120"
        className="h-24 w-24 -rotate-90 md:h-32.5 md:w-32.5"
      >
        <circle
          className="boot-ring-track"
          cx="60"
          cy="60"
          r="52"
          fill="none"
          strokeWidth="2"
        />
        <circle
          ref={ringRef}
          className="boot-ring-progress"
          cx="60"
          cy="60"
          r="52"
          fill="none"
          strokeWidth="2"
          strokeDasharray="327"
          strokeDashoffset="327"
        />
      </svg>
      <b ref={pctRef} className="absolute font-display text-2xl tracking-boot">
        0
      </b>
    </div>
  );
}
