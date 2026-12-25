/**
 * @file progress-line.tsx
 * @description Hairline horizontal progress indicator using Command Deck hairline tokens for Goals & Habits.
 */

import { cn } from "@/lib/cn";

interface ProgressLineProps {
  value: number | null | undefined;
  tone?: "default" | "ok" | "signal" | "bad";
  className?: string;
  label?: string;
}

const FILL_TONE = {
  default: "bg-cd-btn-bg",
  ok: "bg-cd-ok",
  signal: "bg-cd-btn-bg",
  bad: "bg-cd-bad",
} as const;

export function ProgressLine({
  value,
  tone = "default",
  className,
  label,
}: ProgressLineProps) {
  const pct =
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.min(100, value))
      : 0;

  return (
    <div
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label ?? "Progress"}
      className={cn(
        "h-0.75 w-full overflow-hidden rounded-full bg-cd-line",
        className,
      )}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-300",
          FILL_TONE[tone],
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
