/**
 * @file arc-ring.tsx
 * @description Small glowing arc ring widget representing system connectivity
 *              and configured AI provider keys.
 *
 * @responsibilities
 * - Render an arc-glow circular ring with CSS pulse motion.
 * - Respect prefers-reduced-motion to hold still.
 *
 * @dependencies
 * - src/lib/cn.ts
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 * - src/app/admin/(dashboard)/page.tsx
 * - src/app/admin/login/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { cn } from "@/lib/cn";

interface ArcRingProps {
  className?: string;
  size?: "sm" | "md" | "lg";
}

export function ArcRing({ className, size = "sm" }: ArcRingProps) {
  const sizeClasses = {
    sm: "size-2.5 border-[1.5px]",
    md: "size-3.5 border-2",
    lg: "size-5 border-2",
  };

  return (
    <span
      className={cn(
        "relative inline-flex items-center justify-center shrink-0 rounded-full border-arc bg-arc/20 arc-pulse shadow-[var(--shadow-arc-sm)]",
        sizeClasses[size],
        className,
      )}
      aria-hidden="true"
    >
      <span className="size-1 rounded-full bg-arc" />
    </span>
  );
}
