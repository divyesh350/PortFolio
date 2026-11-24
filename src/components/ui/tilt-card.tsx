"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";

interface TiltCardProps {
  children: ReactNode;
  className?: string;
}

export function TiltCard({ children, className }: TiltCardProps) {
  const ref = useRef<HTMLElement | null>(null);

  useGSAP(() => {
    const element = ref.current;
    if (!element) {
      return;
    }

    const canTilt = window.matchMedia(
      "(hover: hover) and (pointer: fine)",
    ).matches;
    if (!canTilt) {
      return;
    }

    const rotateX = gsap.quickTo(element, "rotationX", { duration: 0.4 });
    const rotateY = gsap.quickTo(element, "rotationY", { duration: 0.4 });
    gsap.set(element, { transformPerspective: 900 });

    function onMove(event: PointerEvent) {
      if (!element) {
        return;
      }
      const bounds = element.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width;
      const y = (event.clientY - bounds.top) / bounds.height;
      element.style.setProperty("--mx", `${x * 100}%`);
      element.style.setProperty("--my", `${y * 100}%`);
      rotateY((x - 0.5) * 10);
      rotateX((0.5 - y) * 10);
    }

    function onLeave() {
      rotateX(0);
      rotateY(0);
    }

    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerleave", onLeave);

    return () => {
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <article ref={ref} className={cn("tilt-card panel", className)}>
      {children}
    </article>
  );
}
