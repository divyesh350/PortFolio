/**
 * @file badge.tsx
 * @description Compact monochrome/semantic status badge for Command Deck v9.
 */

import { cn } from "@/lib/cn";

export type BadgeTone = "default" | "ok" | "signal" | "bad" | "muted";

interface BadgeProps {
  children: React.ReactNode;
  className?: string;
  tone?: BadgeTone;
  dot?: boolean;
}

const TONE_CLASS: Record<BadgeTone, string> = {
  default:
    "border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] text-[var(--cd-text,#e9e9e7)]",
  ok: "border-[var(--cd-ok,#4ade80)]/35 bg-[var(--cd-ok,#4ade80)]/10 text-[var(--cd-ok,#4ade80)]",
  signal:
    "border-[var(--cd-signal,#f5a524)]/35 bg-[var(--cd-signal,#f5a524)]/10 text-[var(--cd-signal,#f5a524)]",
  bad: "border-[var(--cd-bad,#f87171)]/35 bg-[var(--cd-bad,#f87171)]/10 text-[var(--cd-bad,#f87171)]",
  muted:
    "border-[var(--cd-line,#222226)] bg-transparent text-[var(--cd-muted,#9b9ba3)]",
};

const DOT_CLASS: Record<BadgeTone, string> = {
  default: "bg-[var(--cd-text,#e9e9e7)]",
  ok: "bg-[var(--cd-ok,#4ade80)]",
  signal: "bg-[var(--cd-signal,#f5a524)]",
  bad: "bg-[var(--cd-bad,#f87171)]",
  muted: "bg-[var(--cd-faint,#7d7d86)]",
};

export function Badge({
  children,
  className,
  tone = "default",
  dot = false,
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4",
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot ? (
        <span
          className={cn("h-1.5 w-1.5 rounded-full shrink-0", DOT_CLASS[tone])}
          aria-hidden="true"
        />
      ) : null}
      {children}
    </span>
  );
}
