/**
 * @file goal-progress-ring.tsx
 * @description Token-styled circular SVG progress ring for Life OS goal cards.
 *
 * @responsibilities
 * - Render a crisp circular determinate progress indicator from `0` to `100`.
 * - Support compact (`sm`), standard (`md`), and inspector (`lg`) sizes.
 *
 * @dependencies
 * - src/lib/cn.ts: cn
 *
 * @usedBy
 * - src/components/admin/life-os/goals-dashboard.tsx
 * - src/components/admin/life-os/goal-detail-drawer.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { cn } from "@/lib/cn";

interface GoalProgressRingProps {
  progressPct: number;
  accentCssVar?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const RING_DIMENSIONS = {
  sm: { box: 38, radius: 15, stroke: 3.5, textClass: "text-[10px]" },
  md: { box: 52, radius: 21, stroke: 4, textClass: "text-xs" },
  lg: { box: 64, radius: 26, stroke: 4.5, textClass: "text-sm" },
} as const;

export function GoalProgressRing({
  progressPct,
  accentCssVar = "var(--color-gold)",
  size = "md",
  className,
}: GoalProgressRingProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(progressPct)));
  const dims = RING_DIMENSIONS[size];
  const center = dims.box / 2;
  const circumference = 2 * Math.PI * dims.radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div
      role="img"
      aria-label={`${clamped}% goal progress`}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        className,
      )}
      style={{ width: dims.box, height: dims.box }}
    >
      <svg
        width={dims.box}
        height={dims.box}
        viewBox={`0 0 ${dims.box} ${dims.box}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={center}
          cy={center}
          r={dims.radius}
          fill="none"
          stroke="var(--color-line)"
          strokeWidth={dims.stroke}
        />
        <circle
          cx={center}
          cy={center}
          r={dims.radius}
          fill="none"
          stroke={clamped >= 100 ? "var(--color-emerald)" : accentCssVar}
          strokeWidth={dims.stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-300 ease-out"
        />
      </svg>
      <span
        className={cn(
          "absolute font-mono font-bold tabular-nums text-ink",
          dims.textClass,
        )}
      >
        {clamped}%
      </span>
    </div>
  );
}
