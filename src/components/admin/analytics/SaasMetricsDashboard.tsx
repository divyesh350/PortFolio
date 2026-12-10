/**
 * @file SaasMetricsDashboard.tsx
 * @description Monochrome Founder SaaS Funnel & MRR Dashboard for /admin/saas-metrics.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Loader2,
  Mic,
  RefreshCw,
  Users,
} from "lucide-react";

interface SaasMetricsPayload {
  totalTenants: number;
  activePaidTenants: number;
  paidConversionPct: number;
  mrrUsd: number;
  mrrInr: number;
  tierBreakdown: { starter: number; pro: number; ultra: number };
  totalBrowserMinutesUsed: number;
  onboardingFunnel: {
    stage_1_keys: number;
    stage_2_prefs: number;
    stage_3_resume: number;
    stage_4_jobs: number;
    stage_5_life: number;
    completed: number;
  };
  voiceCopilotUsed: number;
}

const FUNNEL_LABELS: Array<{
  key: keyof SaasMetricsPayload["onboardingFunnel"];
  label: string;
}> = [
  { key: "stage_1_keys", label: "Stage 1 · BYOK & Browser Keys" },
  { key: "stage_2_prefs", label: "Stage 2 · AI Behavior & Identity" },
  { key: "stage_3_resume", label: "Stage 3 · Resume Hydration" },
  { key: "stage_4_jobs", label: "Stage 4 · Job Platforms & CTC" },
  { key: "stage_5_life", label: "Stage 5 · Life OS Blueprint" },
  { key: "completed", label: "Completed · Launched OS" },
];

export function SaasMetricsDashboard() {
  const [data, setData] = useState<SaasMetricsPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/saas-metrics", { cache: "no-store" });
      if (res.ok) {
        setData((await res.json()) as SaasMetricsPayload);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="text-cd-ink-mute flex items-center gap-2 rounded-xl border border-cd-line bg-cd-surface p-6 text-xs">
        <Loader2 className="size-4 animate-spin" />
        Loading founder SaaS metrics…
      </div>
    );
  }

  const maxFunnel = Math.max(1, data?.totalTenants ?? 1);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-cd-ink-mute text-xs">
          Live multi-tenant MRR, tier conversion, and 5-stage onboarding
          drop-off funnel.
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="text-cd-ink inline-flex items-center gap-1.5 rounded-lg border border-cd-line bg-cd-surface px-3 py-1.5 text-xs font-medium hover:border-cd-line-strong"
        >
          <RefreshCw className="size-3.5" />
          Refresh
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-xl border border-cd-line bg-cd-surface p-4">
          <p className="text-cd-ink-mute text-xs font-medium uppercase">
            Est. MRR
          </p>
          <p className="text-cd-ink mt-2 text-2xl font-semibold">
            ${data?.mrrUsd ?? 0}
          </p>
          <p className="text-cd-ink-mute mt-1 text-xs">
            ₹{(data?.mrrInr ?? 0).toLocaleString("en-IN")} INR eq.
          </p>
        </div>

        <div className="rounded-xl border border-cd-line bg-cd-surface p-4">
          <p className="text-cd-ink-mute text-xs font-medium uppercase">
            Tenants
          </p>
          <p className="text-cd-ink mt-2 flex items-center gap-2 text-2xl font-semibold">
            <Users className="text-cd-ink-soft size-5" />
            {data?.totalTenants ?? 0}
          </p>
          <p className="text-cd-ink-mute mt-1 text-xs">
            {data?.activePaidTenants ?? 0} paid ({data?.paidConversionPct ?? 0}
            %)
          </p>
        </div>

        <div className="rounded-xl border border-cd-line bg-cd-surface p-4">
          <p className="text-cd-ink-mute text-xs font-medium uppercase">
            Browser Minutes
          </p>
          <p className="text-cd-ink mt-2 flex items-center gap-2 text-2xl font-semibold">
            <Activity className="text-cd-ink-soft size-5" />
            {data?.totalBrowserMinutesUsed ?? 0}
          </p>
          <p className="text-cd-ink-mute mt-1 text-xs">
            Docker Chromium metered total
          </p>
        </div>

        <div className="rounded-xl border border-cd-line bg-cd-surface p-4">
          <p className="text-cd-ink-mute text-xs font-medium uppercase">
            Voice Co-Pilot
          </p>
          <p className="text-cd-ink mt-2 flex items-center gap-2 text-2xl font-semibold">
            <Mic className="text-cd-ink-soft size-5" />
            {data?.voiceCopilotUsed ?? 0}
          </p>
          <p className="text-cd-ink-mute mt-1 text-xs">
            Onboarded via Live Voice
          </p>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border border-cd-line bg-cd-surface p-5">
          <h2 className="text-cd-ink flex items-center gap-2 text-sm font-semibold">
            <BarChart3 className="size-4" />
            5-Stage Onboarding Funnel
          </h2>
          <div className="mt-4 space-y-3">
            {FUNNEL_LABELS.map((item) => {
              const count = data?.onboardingFunnel[item.key] ?? 0;
              const pct = Math.min(100, Math.round((count / maxFunnel) * 100));
              return (
                <div key={item.key}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-cd-ink-soft">{item.label}</span>
                    <span className="text-cd-ink font-medium">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-cd-surface-2">
                    <div
                      className="bg-cd-ink h-full rounded-full transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="rounded-xl border border-cd-line bg-cd-surface p-5">
          <h2 className="text-cd-ink text-sm font-semibold">Plan Tier Mix</h2>
          <div className="mt-4 space-y-3">
            {(["starter", "pro", "ultra"] as const).map((tier) => {
              const count = data?.tierBreakdown[tier] ?? 0;
              const pct = Math.min(100, Math.round((count / maxFunnel) * 100));
              return (
                <div
                  key={tier}
                  className="flex items-center justify-between rounded-lg border border-cd-line bg-cd-surface-2 px-3.5 py-2.5 text-xs"
                >
                  <span className="text-cd-ink font-medium uppercase">
                    {tier}
                  </span>
                  <span className="text-cd-ink-soft">
                    {count} workspaces ({pct}%)
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
