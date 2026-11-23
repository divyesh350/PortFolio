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
          ring.style.strokeDashoffset = String(327 * (1 - progress.value / 100));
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
      <svg viewBox="0 0 120 120" className="h-32.5 w-32.5 -rotate-90">
        <circle className="t" cx="60" cy="60" r="52" fill="none" strokeWidth="2" stroke="rgba(235,231,223,.14)" />
        <circle
          ref={ringRef}
          className="p"
          cx="60"
          cy="60"
          r="52"
          fill="none"
          strokeWidth="2"
          stroke="#9fe8ff"
          strokeDasharray="327"
          strokeDashoffset="327"
          style={{ filter: "drop-shadow(0 0 6px #9fe8ff)" }}
        />
      </svg>
      <b ref={pctRef} className="absolute font-display text-2xl tracking-[0.08em]">
        0
      </b>
    </div>
  );
}