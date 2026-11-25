/**
 * @file metric-sparkline.tsx
 * @description Lightweight inline SVG sparkline for Overview metric cards.
 *              Draws purely from pre-loaded numeric series without external chart libraries.
 *
 * @responsibilities
 * - Normalize a numeric series into an SVG polyline + subtle gradient area path.
 * - Mark SVG decorative with aria-hidden="true".
 *
 * @dependencies
 * - None (pure SVG + React)
 *
 * @usedBy
 * - src/app/admin/(dashboard)/page.tsx
 * - src/components/admin/api-usage-plate.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { useId } from "react";
import { cn } from "@/lib/cn";

interface MetricSparklineProps {
  values: number[];
  className?: string;
  height?: number;
}

export function MetricSparkline({
  values,
  className,
  height = 28,
}: MetricSparklineProps) {
  const gradId = useId();
  const series = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const width = 112;
  const padY = 3;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;

  const coords = series.map((v, idx) => {
    const x = (idx / (series.length - 1)) * width;
    const y =
      max === min
        ? height * 0.55
        : height - padY - ((v - min) / span) * (height - padY * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const linePoints = coords.map((p) => `${p.x},${p.y}`).join(" ");
  const areaPath = `M 0,${height} L ${coords
    .map((p) => `${p.x},${p.y}`)
    .join(" L ")} L ${width},${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className={cn("w-full overflow-visible", className)}
      style={{ height }}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.24" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={linePoints}
      />
    </svg>
  );
}
