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
  default: "text-cd-text",
  ok: "text-cd-ok",
  signal: "text-cd-text",
  bad: "text-cd-bad",
} as const;

export function StatStrip({ items, className }: StatStripProps) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface sm:grid-cols-4 sm:divide-x sm:divide-y-0",
        className,
      )}
    >
      {items.map((item) => {
        const inner = (
          <div className="flex flex-col gap-1 px-4 py-3.5 transition-colors hover:bg-cd-surface-2">
            <span className="font-mono text-2xs tracking-label text-cd-faint uppercase">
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
              <span className="truncate text-xs text-cd-muted">
                {item.sublabel}
              </span>
            ) : null}
          </div>
        );

        return item.href ? (
          <Link
            key={item.id}
            href={item.href}
            className="block focus-visible:outline-hidden"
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
