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
  default: "border-cd-line-strong bg-cd-surface text-cd-text",
  ok: "border-cd-ok/35 bg-cd-ok/10 text-cd-ok",
  signal: "border-cd-line-strong bg-cd-surface-2 text-cd-text",
  bad: "border-cd-bad/35 bg-cd-bad/10 text-cd-bad",
  muted: "border-cd-line bg-transparent text-cd-muted",
};

const DOT_CLASS: Record<BadgeTone, string> = {
  default: "bg-cd-text",
  ok: "bg-cd-ok",
  signal: "bg-cd-text",
  bad: "bg-cd-bad",
  muted: "bg-cd-faint",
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
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs/4 font-medium",
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot ? (
        <span
          className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS[tone])}
          aria-hidden="true"
        />
      ) : null}
      {children}
    </span>
  );
}
