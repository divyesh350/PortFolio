/**
 * @file usage-ui-parts.tsx
 * @description Shared display primitives and constants for `/admin/usage`.
 */

import { cn } from "@/lib/cn";
import type { UsageRange } from "@/server/jarvis/usage-repository";

export type UsageTabId = "overview" | "models" | "errors" | "apis";

export const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: "today", label: "Today (IST)" },
  { value: "7d", label: "Last 7 Days" },
  { value: "all", label: "All Time" },
];

export const TAB_ITEMS: Array<{ id: UsageTabId; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "models", label: "AI Models & Rotation" },
  { id: "errors", label: "Errors & Breakers" },
  { id: "apis", label: "3rd-Party APIs" },
];

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString("en-IN");
}

export function StatusPill({
  state,
  label,
}: {
  state: "live" | "degraded" | "unconfigured" | "warning" | "ok";
  label: string;
}) {
  const tone =
    state === "live" || state === "ok"
      ? "border-emerald/40 bg-emerald/10 text-emerald"
      : state === "degraded" || state === "warning"
        ? "border-crimson/40 bg-crimson/10 text-crimson"
        : "border-line bg-cd-surface-2 text-mute";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-3xs tracking-wider uppercase",
        tone,
      )}
    >
      {label}
    </span>
  );
}

export function QuotaProgressBar({
  pct,
  label,
}: {
  pct: number | null;
  label: string;
}) {
  const clamped = pct === null ? 0 : Math.min(100, Math.max(0, pct));
  const atThreshold = clamped >= 85;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between font-mono text-3xs text-mute">
        <span>{label}</span>
        <span
          className={cn(
            "tabular-nums",
            atThreshold ? "font-semibold text-crimson" : "text-ink",
          )}
        >
          {pct === null ? "—" : `${pct}%`}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-cd-surface-2">
        <div
          className={cn(
            "h-full transition-all",
            atThreshold ? "bg-crimson" : "bg-ink",
          )}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}
