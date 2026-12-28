/**
 * @file status-pill.tsx
 * @description Monochrome semantic state pill using neutral contrast and explicit text labels.
 */

import { cn } from "@/lib/cn";

const LABELS: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting_approval: "Waiting approval",
  waiting_input: "Waiting input",
  succeeded: "Succeeded",
  completed: "Succeeded",
  partial: "Partial",
  failed: "Failed",
  cancelled: "Cancelled",
  stale: "Stale",
  enabled: "Enabled",
  disabled: "Disabled",
};

export function StatusPill({
  state,
  className,
}: {
  state: string;
  className?: string;
}) {
  const normalized = state.toLowerCase();
  const label = LABELS[normalized] ?? state;
  const active = normalized === "running" || normalized === "queued";
  const failed = normalized === "failed" || normalized === "stale";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-3xs tracking-label uppercase",
        active
          ? "border-cd-text/60 bg-cd-surface-2 text-cd-text"
          : failed
            ? "border-cd-bad/50 bg-cd-surface text-cd-bad"
            : "border-cd-line bg-cd-surface text-cd-muted",
        className,
      )}
    >
      {label}
    </span>
  );
}
