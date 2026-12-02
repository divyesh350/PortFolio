/**
 * @file stat-strip.tsx
 * @description Flat 4-column hairline StatStrip used across Today, Goals, and Usage.
 *              Strictly uses tabular numerals and renders a single metric + concise sublabel.
 */

import Link from "next/link";
import { cn } from "@/lib/cn";

export interface StatStripItem {
  id: string;
  label: string;
  value: string | number;
  sublabel?: string;
  href?: string;
  tone?: "default" | "ok" | "signal" | "bad";
}

interface StatStripProps {
  items: readonly StatStripItem[];
  className?: string;
}

const VALUE_TONE_CLASS = {
  default: "text-[var(--cd-text,#e9e9e7)]",
  ok: "text-[var(--cd-ok,#4ade80)]",
  signal: "text-[var(--cd-signal,#f5a524)]",
  bad: "text-[var(--cd-bad,#f87171)]",
} as const;

export function StatStrip({ items, className }: StatStripProps) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 divide-y divide-[var(--cd-line,#222226)] overflow-hidden rounded-xl border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] sm:grid-cols-4 sm:divide-x sm:divide-y-0",
        className,
      )}
    >
      {items.map((item) => {
        const inner = (
          <div className="flex flex-col gap-1 px-4 py-3.5 transition-colors hover:bg-[var(--cd-surface-2,#17171b)]">
            <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              {item.label}
            </span>
            <span
              className={cn(
                "text-xl font-semibold tracking-tight tabular-nums",
                VALUE_TONE_CLASS[item.tone ?? "default"],
              )}
            >
              {item.value}
            </span>
            {item.sublabel ? (
              <span className="truncate text-xs text-[var(--cd-muted,#9b9ba3)]">
                {item.sublabel}
              </span>
            ) : null}
          </div>
        );

        return item.href ? (
          <Link
            key={item.id}
            href={item.href}
            className="block focus-visible:outline-none"
          >
            {inner}
          </Link>
        ) : (
          <div key={item.id}>{inner}</div>
        );
      })}
    </div>
  );
}
