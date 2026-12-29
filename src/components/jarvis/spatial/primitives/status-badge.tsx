"use client";

/**
 * @file status-badge.tsx
 * @description Spatial D1 status badge with mandatory icon + text label
 *              so state is never communicated by color alone.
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
import { cn } from "@/lib/cn";

export type SpatialStatusTone = "neutral" | "accent" | "review" | "ok" | "bad";

export interface SpatialStatusMeta {
  label: string;
  tone: SpatialStatusTone;
}

const STATUS_MAP: Record<string, SpatialStatusMeta> = {
  succeeded: { label: "Done", tone: "ok" },
  completed: { label: "Done", tone: "ok" },
  ready: { label: "Ready", tone: "ok" },
  running: { label: "Running", tone: "accent" },
  queued: { label: "Queued", tone: "neutral" },
  paused: { label: "Paused", tone: "neutral" },
  partial: { label: "Partial", tone: "neutral" },
  waiting_approval: { label: "Needs review", tone: "review" },
  waiting_input: { label: "Needs input", tone: "review" },
  waiting_retry: { label: "Waiting retry", tone: "review" },
  reconcile_required: { label: "Needs check", tone: "review" },
  blocked: { label: "Blocked", tone: "review" },
  stale: { label: "Stale", tone: "review" },
  failed: { label: "Failed", tone: "bad" },
  error: { label: "Failed", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export function getSpatialStatusMeta(state: string): SpatialStatusMeta {
  return (
    STATUS_MAP[state.toLowerCase()] ?? {
      label: state,
      tone: "neutral",
    }
  );
}

const TONE_CLASSES: Record<SpatialStatusTone, string> = {
  neutral: "bg-jv-well text-jv-muted border-[var(--jv-line)]",
  accent: "bg-jv-accent-soft text-jv-accent border-[var(--jv-accent-line)]",
  review: "bg-jv-review-soft text-jv-review border-[var(--jv-review-line)]",
  ok: "bg-jv-ok-soft text-jv-ok border-[var(--jv-ok-line)]",
  bad: "bg-jv-bad-soft text-jv-bad border-[var(--jv-bad-line)]",
};

function StatusIcon({
  state,
  tone,
}: {
  state: string;
  tone: SpatialStatusTone;
}) {
  const normalized = state.toLowerCase();
  if (normalized === "running") {
    return (
      <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
    );
  }
  if (normalized === "paused") {
    return <PauseCircle className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (normalized === "cancelled") {
    return <Slash className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (tone === "ok") {
    return <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (tone === "review") {
    return <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (tone === "bad") {
    return <AlertCircle className="size-3 shrink-0" aria-hidden="true" />;
  }
  return <Clock className="size-3 shrink-0" aria-hidden="true" />;
}

export function SpatialStatusBadge({
  state,
  labelOverride,
  className,
}: {
  state: string;
  labelOverride?: string;
  className?: string;
}) {
  const meta = getSpatialStatusMeta(state);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap",
        TONE_CLASSES[meta.tone],
        className,
      )}
    >
      <StatusIcon state={state} tone={meta.tone} />
      <span>{labelOverride ?? meta.label}</span>
    </span>
  );
}
