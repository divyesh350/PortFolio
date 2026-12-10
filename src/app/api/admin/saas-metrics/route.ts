/**
 * @file route.ts
 * @description Next.js bridge for GET /api/admin/saas-metrics.
 */

import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/admin/saas-metrics",
    contextLabel: "GET /api/admin/saas-metrics",
    fallbackWhenUnconfigured: {
      totalTenants: 1,
      activePaidTenants: 1,
      paidConversionPct: 100,
      mrrUsd: 49,
      mrrInr: 2999,
      tierBreakdown: { starter: 0, pro: 0, ultra: 1 },
      totalBrowserMinutesUsed: 0,
      onboardingFunnel: {
        stage_1_keys: 1,
        stage_2_prefs: 1,
        stage_3_resume: 1,
        stage_4_jobs: 1,
        stage_5_life: 1,
        completed: 1,
      },
      voiceCopilotUsed: 0,
    },
  });
}
