"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { RefObject } from "react";

import { useClientReady } from "@/hooks/use-client-ready";
import { prefersReducedMotion } from "@/lib/reduced-motion";

gsap.registerPlugin(ScrollTrigger);

interface HorizontalPinTrackProps {
  trackRef: RefObject<HTMLElement | null>;
  pinRef: RefObject<HTMLElement | null>;
  projectCount: number;
  onActiveIndexChange?: (index: number) => void;
}

export function HorizontalPinTrack({
  trackRef,
  pinRef,
  projectCount,
  onActiveIndexChange,
}: HorizontalPinTrackProps) {
  const ready = useClientReady();

  useGSAP(() => {
    if (!ready || prefersReducedMotion()) {
      return;
    }

    const track = trackRef.current;
    const pin = pinRef.current;

    if (!track || !pin) {
      return;
    }

    const getDistance = () =>
      Math.max(
        0,
        track.scrollWidth - window.innerWidth + window.innerWidth * 0.08,
      );

    const tween = gsap.to(track, {
      x: () => -getDistance(),
      ease: "none",
      scrollTrigger: {
        id: "work-horizontal",
        trigger: "#work",
        start: "top top",
        end: () => `+=${getDistance()}`,
        pin,
        scrub: 0.85,
        invalidateOnRefresh: true,
        anticipatePin: 1,
        onUpdate(self) {
          if (!onActiveIndexChange || projectCount <= 1) {
            return;
          }
          const index = Math.round(self.progress * (projectCount - 1));
          onActiveIndexChange(index);
        },
      },
    });

    const refresh = () => {
      ScrollTrigger.refresh();
    };

    window.addEventListener("resize", refresh);
    const frame = requestAnimationFrame(refresh);
    const delayed = window.setTimeout(refresh, 400);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(delayed);
      window.removeEventListener("resize", refresh);
      tween.scrollTrigger?.kill();
      tween.kill();
      gsap.set(track, { clearProps: "transform" });
    };
  }, [ready, projectCount, trackRef, pinRef, onActiveIndexChange]);

  return null;
}

export function scrollWorkToIndex(index: number, projectCount: number) {
  const trigger = ScrollTrigger.getById("work-horizontal");
  if (!trigger || projectCount <= 1) {
    return;
  }

  const ratio = index / (projectCount - 1);
  const targetScroll =
    trigger.start + ratio * (trigger.end - trigger.start);

  window.scrollTo({
    top: targetScroll,
    behavior: "smooth",
  });
}