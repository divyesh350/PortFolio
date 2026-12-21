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
          <div className="flex min-w-0 flex-col gap-1 p-3 transition-colors hover:bg-cd-surface-2 sm:px-4 sm:py-3.5">
            <span className="font-mono text-2xs tracking-label text-cd-muted uppercase">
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
              <span className="hidden truncate text-xs text-cd-muted sm:block">
                {item.sublabel}
              </span>
            ) : null}
          </div>
        );

        return item.href ? (
          <Link
            key={item.id}
            href={item.href}
            className="block min-w-0 focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            {inner}
          </Link>
        ) : (
          <div key={item.id} className="min-w-0">
            {inner}
          </div>
        );
      })}
    </div>
  );
}
