/**
 * @file progress-line.tsx
 * @description Hairline horizontal progress indicator (3px track `#222226`) for Goals & Habits.
 */

import { cn } from "@/lib/cn";

interface ProgressLineProps {
  value: number | null | undefined;
  tone?: "default" | "ok" | "signal" | "bad";
  className?: string;
  label?: string;
}

const FILL_TONE = {
  default: "bg-[var(--cd-btn-bg,#ececea)]",
  ok: "bg-[var(--cd-ok,#4ade80)]",
  signal: "bg-[var(--cd-signal,#f5a524)]",
  bad: "bg-[var(--cd-bad,#f87171)]",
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
        "h-[3px] w-full overflow-hidden rounded-full bg-[var(--cd-line,#222226)]",
        className,
      )}
    >
      <div
        className={cn(
          "h-full rounded-full transition-all duration-300",
          FILL_TONE[tone],
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
