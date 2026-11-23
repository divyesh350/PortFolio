"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useRef } from "react";

import type { SkillMarqueeToken } from "@/types/portfolio";
import { cn } from "@/lib/cn";

gsap.registerPlugin(ScrollTrigger);

interface VelocityMarqueeRowProps {
  items: SkillMarqueeToken[];
  direction: "left" | "right";
  shiftPercent: number;
}

export function VelocityMarqueeRow({
  items,
  direction,
  shiftPercent,
}: VelocityMarqueeRowProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useGSAP(() => {
    const row = ref.current;
    if (!row) {
      return;
    }

    const from = shiftPercent > 0 ? -14 : 0;
    const to = shiftPercent > 0 ? 0 : shiftPercent;

    gsap.fromTo(
      row,
      { xPercent: from },
      {
        xPercent: to,
        ease: "none",
        scrollTrigger: {
          trigger: "#skills",
          start: "top bottom",
          end: "bottom top",
          scrub: true,
        },
      },
    );
  }, [direction, shiftPercent]);

  return (
    <div
      ref={ref}
      className="row whitespace-nowrap font-display text-(length:--text-marquee) leading-[1.02] font-black uppercase will-change-transform"
    >
      {items.map((item, index) => (
        <span key={`${item.label}-${index}`}>
          <span className={cn(item.outlined && "text-stroke-muted")}>
            {item.label}
          </span>
          {index < items.length - 1 ? (
            <em className="px-[0.3em] not-italic text-red">/</em>
          ) : null}
        </span>
      ))}
    </div>
  );
}