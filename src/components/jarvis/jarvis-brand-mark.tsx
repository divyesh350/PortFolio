/**
 * @file jarvis-brand-mark.tsx
 * @description Monochrome geometric JARVIS v16 brand mark and wordmark pairing.
 *              Constructed on a 32x32 grid with an open 56-degree Approval Seam
 *              notch (-72deg to -16deg), cardinal calibration ticks (omitted
 *              below 18px for favicon clarity), gate pin square, and core dot.
 *
 * @responsibilities
 * - Render single-color currentColor SVG brand mark with zero gradients/glows
 * - Render tracked JARVIS v16 wordmark pairing for HUD header and /login
 *
 * @dependencies
 * - cn: Tailwind class merging helper
 *
 * @usedBy
 * - JARVIS OS navigation headers and /login lockup
 *
 * @author Divyesh
 * @created 2026-12-21
 */

import { cn } from "@/lib/cn";

export interface JarvisBrandMarkProps {
  /** Rendered square width and height in CSS pixels. Defaults to 24. */
  size?: number;
  className?: string;
  /** Optional accessible label. Omit when decorative beside a text wordmark. */
  title?: string;
}

export interface JarvisWordmarkProps {
  markSize?: number;
  label?: string;
  version?: string;
  className?: string;
}

/**
 * Renders the 32x32 monochrome aperture mark with its 56-degree top-right
 * Approval Seam notch. Uses `currentColor` with zero gradients or filters.
 */
export function JarvisBrandMark({
  size = 24,
  className,
  title,
}: JarvisBrandMarkProps) {
  const showTicks = size >= 18;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={cn("shrink-0", className)}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {/* Outer calibrated ring (r=12) open across -72deg..-16deg (56deg Approval Seam) */}
      <path
        d="M27.54 12.69 A12 12 0 1 1 19.71 4.59"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      {/* Approval gate pin centered along the -44deg notch bisector */}
      <rect x="23.9" y="5.6" width="2.75" height="2.75" fill="currentColor" />
      {/* Cardinal calibration ticks (dropped below 18px to keep 16px favicons crisp) */}
      {showTicks ? (
        <path
          d="M16 1.5V5.5M16 26.5V30.5M1.5 16H5.5M26.5 16H30.5"
          stroke="currentColor"
          strokeWidth="1.25"
        />
      ) : null}
      {/* Central Neural Core dot */}
      <circle cx="16" cy="16" r="3" fill="currentColor" />
    </svg>
  );
}

/**
 * Renders the monochrome mark paired with the tracked JARVIS wordmark and
 * optional version micro-tag.
 */
export function JarvisWordmark({
  markSize = 20,
  label = "JARVIS",
  version = "v16",
  className,
}: JarvisWordmarkProps) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <JarvisBrandMark size={markSize} />
      <span className="font-mono text-sm font-semibold tracking-[0.2em] uppercase">
        {label}
      </span>
      {version ? (
        <span className="rounded-sm border border-cd-line px-1 py-px font-mono text-4xs text-cd-faint">
          {version}
        </span>
      ) : null}
    </span>
  );
}
