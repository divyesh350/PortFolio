import type { SkillMarqueeToken } from "@/types/portfolio";
import { cn } from "@/lib/cn";

interface MarqueePreviewProps {
  items: SkillMarqueeToken[];
}

export function MarqueePreview({ items }: MarqueePreviewProps) {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-bg p-3">
      <div className="overflow-x-auto whitespace-nowrap font-display text-xl font-black uppercase sm:text-2xl">
        {items.map((item, index) => (
          <span key={`${item.label}-${index}`}>
            <span className={cn(item.outlined && "text-stroke-muted")}>
              {item.label}
            </span>
            {index < items.length - 1 ? (
              <em className="px-1 not-italic text-red">/</em>
            ) : null}
          </span>
        ))}
      </div>
    </div>
  );
}
