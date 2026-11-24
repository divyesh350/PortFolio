"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useRef } from "react";

export function CustomCursor() {
  const ref = useRef<HTMLDivElement | null>(null);

  useGSAP(() => {
    const cursor = ref.current;
    if (!cursor) {
      return;
    }

    if (window.matchMedia("(pointer: coarse)").matches) {
      return;
    }

    const moveX = gsap.quickTo(cursor, "x", { duration: 0.25, ease: "power3" });
    const moveY = gsap.quickTo(cursor, "y", { duration: 0.25, ease: "power3" });

    function onMove(event: PointerEvent) {
      if (!cursor) {
        return;
      }
      cursor.style.opacity = "1";
      moveX(event.clientX);
      moveY(event.clientY);
    }

    function onEnter(event: Event) {
      const target = event.currentTarget as HTMLElement;
      gsap.to(cursor, {
        scale: target.classList.contains("panel") ? 3.5 : 2.6,
        duration: 0.3,
      });
    }

    function onLeave() {
      gsap.to(cursor, { scale: 1, duration: 0.3 });
    }

    window.addEventListener("pointermove", onMove);

    const interactiveElements = document.querySelectorAll("a, .panel");
    interactiveElements.forEach((element) => {
      element.addEventListener("mouseenter", onEnter);
      element.addEventListener("mouseleave", onLeave);
    });

    return () => {
      window.removeEventListener("pointermove", onMove);
      interactiveElements.forEach((element) => {
        element.removeEventListener("mouseenter", onEnter);
        element.removeEventListener("mouseleave", onLeave);
      });
    };
  }, []);

  return (
    <div
      ref={ref}
      className="custom-cursor pointer-events-none fixed top-0 left-0 z-(--z-cursor) h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 mix-blend-difference"
    />
  );
}
