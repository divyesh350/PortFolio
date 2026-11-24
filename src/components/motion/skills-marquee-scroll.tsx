"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { RefObject } from "react";

import { useGsapReady } from "@/hooks/use-gsap-ready";
import { prefersReducedMotion } from "@/lib/reduced-motion";

gsap.registerPlugin(ScrollTrigger);

interface SkillsMarqueeScrollProps {
  sectionRef: RefObject<HTMLElement | null>;
  rowCount: number;
}

export function SkillsMarqueeScroll({
  sectionRef,
  rowCount,
}: SkillsMarqueeScrollProps) {
  const gsapReady = useGsapReady();

  useGSAP(() => {
    if (!gsapReady || prefersReducedMotion()) {
      return;
    }

    const section = sectionRef.current;
    if (!section) {
      return;
    }

    const rows = section.querySelectorAll<HTMLElement>(".row");
    if (!rows.length) {
      return;
    }

    const ctx = gsap.context(() => {
      rows.forEach((row) => {
        const shift = Number(row.dataset.shift ?? 0);
        const from = shift > 0 ? -14 : 0;
        const to = shift > 0 ? 0 : shift;

        gsap.fromTo(
          row,
          { xPercent: from },
          {
            xPercent: to,
            ease: "none",
            immediateRender: false,
            scrollTrigger: {
              trigger: section,
              start: "top bottom",
              end: "bottom top",
              scrub: true,
              invalidateOnRefresh: true,
            },
          },
        );
      });
    }, section);

    const refresh = () => ScrollTrigger.refresh();
    const frame = requestAnimationFrame(refresh);
    const delayed = window.setTimeout(refresh, 400);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(delayed);
      ctx.revert();
    };
  }, [gsapReady, rowCount, sectionRef]);

  return null;
}
