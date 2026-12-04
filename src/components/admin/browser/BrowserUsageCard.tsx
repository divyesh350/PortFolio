"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";

interface UsagePayload {
  month: string;
  sessions: number;
  submitted: number;
  units: number;
  monthlyUnitCap: number;
  successRate: number | null;
  bySite: Array<{ site: string; sessions: number; submitted: number }>;
}

export function BrowserUsageCard() {
  const [usage, setUsage] = useState<UsagePayload | null>(null);

  useEffect(() => {
    void fetch("/api/admin/browser/usage")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setUsage(json as UsagePayload | null));
  }, []);

  if (!usage) return null;
  const rate =
    usage.successRate === null
      ? "—"
      : `${Math.round(usage.successRate * 100)}%`;

  return (
    <Card className="border-line p-4 space-y-2">
      <h2 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
        Browser usage · {usage.month}
      </h2>
      <p className="text-xs font-mono text-mute">
        {usage.sessions} sessions · {usage.submitted} submitted · {usage.units}/
        {usage.monthlyUnitCap} units · success {rate}
      </p>
      <ul className="text-[11px] font-mono text-ink-soft">
        {usage.bySite.map((site) => (
          <li key={site.site}>
            {site.site}: {site.sessions} opened, {site.submitted} submitted
          </li>
        ))}
      </ul>
    </Card>
  );
}
