"use client";

import { useEffect, useState } from "react";
import { apiFetchJson } from "@/lib/http/api-client";
import { Card } from "@/components/ui/card";

interface ProviderStatusView {
  provider: string;
  label: string;
  configured: boolean;
  budgetUsedPct: number;
  spentMicros: number;
  monthlyBudgetMicros: number;
  lastLatencyMs: number | null;
  breakerUntil: string | null;
  breakerActive?: boolean;
}

interface UsagePayload {
  month: string;
  sessions: number;
  submitted: number;
  units: number;
  monthlyUnitCap: number;
  successRate: number | null;
  bySite: Array<{ site: string; sessions: number; submitted: number }>;
  providers?: ProviderStatusView[];
}

export function BrowserUsageCard() {
  const [usage, setUsage] = useState<UsagePayload | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetchJson<UsagePayload>("/api/admin/browser/usage", {
      signal: controller.signal,
    })
      .then((payload) => {
        if (controller.signal.aborted || !payload) return;
        const observedAt = Date.now();
        setUsage({
          ...payload,
          providers: payload.providers?.map((provider) => ({
            ...provider,
            breakerActive: Boolean(
              provider.breakerUntil &&
              new Date(provider.breakerUntil).getTime() > observedAt,
            ),
          })),
        });
      })
      .catch(() => {
        /* retain unmounted / fallback card if usage endpoint is unavailable */
      });
    return () => controller.abort();
  }, []);

  if (!usage) return null;
  const rate =
    usage.successRate === null
      ? "—"
      : `${Math.round(usage.successRate * 100)}%`;

  return (
    <Card className="space-y-3 border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-sm font-bold tracking-wider text-ink uppercase">
          Browser usage · {usage.month}
        </h2>
        <span className="font-mono text-xs text-mute">
          {usage.sessions} sessions · {usage.submitted} submitted ·{" "}
          {usage.units}/{usage.monthlyUnitCap} units · success {rate}
        </span>
      </div>

      {usage.bySite.length > 0 && (
        <ul className="flex flex-wrap gap-3 font-mono text-2xs text-ink-soft">
          {usage.bySite.map((site) => (
            <li key={site.site}>
              {site.site}: {site.sessions} opened, {site.submitted} submitted
            </li>
          ))}
        </ul>
      )}

      {usage.providers && usage.providers.length > 0 && (
        <div className="grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2 lg:grid-cols-4">
          {usage.providers.map((p) => {
            const breakerActive = p.breakerActive === true;
            return (
              <div
                key={p.provider}
                className="rounded-sm border border-line bg-bg/60 p-2 font-mono text-3xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">{p.label}</span>
                  <span
                    className={breakerActive ? "text-crimson" : "text-mute"}
                  >
                    {breakerActive
                      ? "BREAKER"
                      : p.configured
                        ? "ready"
                        : "unconfigured"}
                  </span>
                </div>
                <p className="mt-1 text-mute tabular-nums">
                  Budget: {p.budgetUsedPct}% ($
                  {(p.spentMicros / 1_000_000).toFixed(2)})
                  {p.lastLatencyMs ? ` · ${p.lastLatencyMs}ms` : ""}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
