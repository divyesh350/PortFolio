/**
 * @file status-pill.tsx
 * @description Semantic state pill with mandatory icon + text label so status
 *              is never conveyed by color alone. Works in both monochrome
 *              `.admin-command-deck` and `.jarvis-spatial`.
 */

import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  ShieldAlert,
  Slash,
} from "lucide-react";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import { SpatialStatusBadge } from "@/components/jarvis/spatial/primitives/status-badge";
import { cn } from "@/lib/cn";

const LABELS: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  paused: "Paused",
  waiting_approval: "Needs review",
  waiting_input: "Needs input",
  waiting_retry: "Waiting retry",
  reconcile_required: "Needs check",
  succeeded: "Done",
  completed: "Done",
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
  const spatial = useIsSpatial();
  if (spatial)
    return <SpatialStatusBadge state={state} className={className} />;
  const normalized = state.toLowerCase();
  const label = LABELS[normalized] ?? state;
  const running = normalized === "running";
  const queued = normalized === "queued";
  const paused = normalized === "paused";
  const cancelled = normalized === "cancelled";
  const review =
    normalized === "waiting_approval" ||
    normalized === "waiting_input" ||
    normalized === "waiting_retry" ||
    normalized === "reconcile_required" ||
    normalized === "stale";
  const ok = normalized === "succeeded" || normalized === "completed";
  const failed = normalized === "failed";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-3xs tracking-label uppercase",
        running
          ? "border-cd-text/60 bg-cd-surface-2 text-cd-text"
          : review
            ? "border-cd-warn/45 bg-cd-surface-2 text-cd-warn"
            : ok
              ? "border-cd-ok/40 bg-cd-surface text-cd-ok"
              : failed
                ? "border-cd-bad/50 bg-cd-surface text-cd-bad"
                : "border-cd-line bg-cd-surface text-cd-muted",
        className,
      )}
    >
      {running ? (
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
      ) : review ? (
        <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
      ) : ok ? (
        <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
      ) : failed ? (
        <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
      ) : paused ? (
        <PauseCircle className="size-3 shrink-0" aria-hidden="true" />
      ) : cancelled ? (
        <Slash className="size-3 shrink-0" aria-hidden="true" />
      ) : queued ? (
        <Clock className="size-3 shrink-0" aria-hidden="true" />
      ) : null}
      <span>{label}</span>
    </span>
  );
}
