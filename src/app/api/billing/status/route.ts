/**
 * @file route.ts
 * @description Next.js bridge for GET /api/billing/status.
 */

import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/billing/status",
    contextLabel: "GET /api/billing/status",
    fallbackWhenUnconfigured: {
      tenantId: "default",
      slug: "default",
      planTier: "ultra",
      billingStatus: "active",
      aiKeyMode: "byok",
      browserMinutesUsed: 0,
      browserMinutesCap: 9999,
      saasMode: false,
    },
  });
}
