/**
 * @file summary-section.tsx
 * @description Shared monochrome status wrapper for Today & workspace summary
 *              sections with explicit fresh/stale/empty/unavailable states.
 */

import type { ReactNode } from "react";

export type SummaryHealth = "fresh" | "stale" | "unavailable" | "empty";

export interface SummarySectionProps {
  title: string;
  health: SummaryHealth;
  asOf?: string | null;
  errorCode?: string | null;
  action?: ReactNode;
  children: ReactNode;
}

const HEALTH_LABEL: Record<SummaryHealth, string> = {
  fresh: "Fresh",
  stale: "Stale",
  unavailable: "Unavailable",
  empty: "Empty",
};

export function SummarySection({
  title,
  health,
  asOf,
  errorCode,
  action,
  children,
}: SummarySectionProps) {
  const formattedTime =
    asOf && !Number.isNaN(new Date(asOf).getTime())
      ? new Date(asOf).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })
      : null;

  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
        <span>{title}</span>
        <div className="flex items-center gap-2">
          <span>
            {HEALTH_LABEL[health]}
            {formattedTime ? ` · ${formattedTime}` : ""}
            {errorCode ? ` (${errorCode})` : ""}
          </span>
          {action}
        </div>
      </div>
      {children}
    </section>
  );
}
