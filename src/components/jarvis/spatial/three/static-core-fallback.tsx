"use client";

/**
 * @file static-core-fallback.tsx
 * @description Accessible static SVG/CSS Neural Core fallback rendered when
 *              WebGL context is lost, unavailable, or `prefers-reduced-motion`
 *              is enabled. Preserves click interaction and real state cues.
 */

import { cn } from "@/lib/cn";

export type CoreVisualState =
  "idle" | "active" | "waiting_approval" | "error" | "completed";

const STATE_LABEL: Record<CoreVisualState, string> = {
  idle: "Ready",
  active: "Working",
  waiting_approval: "Waiting for review",
  error: "Needs attention",
  completed: "Completed",
};

export function StaticCoreFallback({
  state = "idle",
  onSelect,
  className,
}: {
  state?: CoreVisualState;
  onSelect?: () => void;
  className?: string;
}) {
  const strokeColor =
    state === "waiting_approval"
      ? "var(--jv-review, var(--cd-warn))"
      : state === "error"
        ? "var(--jv-bad, var(--cd-bad))"
        : "var(--jv-accent, var(--cd-text))";

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={`Neural Core · ${STATE_LABEL[state]}. Open activity list.`}
      className={cn(
        "group relative grid size-48 place-items-center rounded-full border border-cd-line bg-cd-surface/80 text-cd-text transition-colors hover:border-cd-text/40 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cd-text",
        className,
      )}
    >
      <svg
        viewBox="0 0 160 160"
        className="size-40"
        aria-hidden="true"
        fill="none"
      >
        <circle
          cx="80"
          cy="80"
          r="62"
          stroke={strokeColor}
          strokeOpacity="0.28"
          strokeWidth="1.5"
        />
        <circle
          cx="80"
          cy="80"
          r="46"
          stroke={strokeColor}
          strokeOpacity={state === "idle" ? "0.35" : "0.75"}
          strokeWidth="2"
          strokeDasharray={state === "active" ? "72 34" : undefined}
        />
        <circle
          cx="80"
          cy="80"
          r="26"
          fill={strokeColor}
          fillOpacity={state === "idle" ? "0.14" : "0.24"}
          stroke={strokeColor}
          strokeOpacity="0.7"
          strokeWidth="1.5"
        />
      </svg>
      <span className="pointer-events-none absolute bottom-5 rounded-full border border-cd-line bg-cd-bg/90 px-2.5 py-0.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
        {STATE_LABEL[state]}
      </span>
    </button>
  );
}
