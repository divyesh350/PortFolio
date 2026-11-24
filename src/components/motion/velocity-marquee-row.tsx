"use client";

import { cn } from "@/lib/cn";
import type { SkillMarqueeToken } from "@/types/portfolio";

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
  return (
    <div
      data-shift={shiftPercent}
      data-direction={direction}
      className="row whitespace-nowrap font-display text-(length:--text-marquee) leading-marquee font-black uppercase will-change-transform"
    >
      {items.map((item, index) => (
        <span key={`${item.label}-${index}`}>
          <span className={cn(item.outlined && "text-stroke-muted")}>
            {item.label}
          </span>
          {index < items.length - 1 ? (
            <em className="marquee-sep not-italic text-red">/</em>
          ) : null}
        </span>
      ))}
    </div>
  );
}
