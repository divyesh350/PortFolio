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
}

export function HorizontalPinTrack({
  trackRef,
  pinRef,
  projectCount,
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

    const mm = gsap.matchMedia();

    mm.add("(min-width: 768px)", () => {
      const getDistance = () =>
        Math.max(
          0,
          track.scrollWidth - window.innerWidth + window.innerWidth * 0.08,
        );

      const tween = gsap.to(track, {
        x: () => -getDistance(),
        ease: "none",
        scrollTrigger: {
          trigger: "#work",
          start: "top top",
          end: () => `+=${getDistance()}`,
          pin,
          scrub: 1,
          invalidateOnRefresh: true,
          anticipatePin: 1,
        },
      });

      return () => {
        tween.scrollTrigger?.kill();
        tween.kill();
        gsap.set(track, { clearProps: "transform" });
      };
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
      mm.revert();
    };
  }, [ready, projectCount, trackRef, pinRef]);

  return null;
}