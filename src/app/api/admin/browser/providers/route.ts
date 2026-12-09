/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/browser/providers`) listing browser
 *              provider configurations, budgets, latency, and circuit-breaker status,
 *              and updating provider strategy, priority, budgets, or resetting breakers.
 *
 * @responsibilities
 * - `GET`: Return `providers` list + current `browserProviderStrategy`.
 * - `POST`: Update provider settings (`enabled`, `priority`, `monthlyBudgetMicros`,
 *           `resetBreaker`) or global `browserProviderStrategy`.
 *
 * @dependencies
 * - next/server, zod
 * - src/server/auth/session: requireAdminSession
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/browser/provider-router
 * - src/server/jarvis/voice-settings-repository: getJarvisSettings
 *
 * @usedBy
 * - src/components/admin/usage/UsageObservabilityDashboard.tsx
 * - src/components/admin/settings/browser-policy-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { listBrowserProviderStatuses } from "@/server/jarvis/browser/provider-router";
import {
  BROWSER_PROVIDER_IDS,
  BROWSER_PROVIDER_STRATEGIES,
} from "@/server/jarvis/browser/providers";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

const postSchema = z.object({
  strategy: z.enum(BROWSER_PROVIDER_STRATEGIES).optional(),
  provider: z.enum(BROWSER_PROVIDER_IDS).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(1).max(1000).optional(),
  monthlyBudgetMicros: z.number().int().min(0).max(500_000_000).optional(),
  resetBreaker: z.boolean().optional(),
});

export async function GET(): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [providers, settings] = await Promise.all([
    listBrowserProviderStatuses(),
    getJarvisSettings().catch(() => null),
  ]);
  const strategy =
    (settings as { browserProviderStrategy?: string } | null)
      ?.browserProviderStrategy ?? "smart";

  return NextResponse.json(
    { providers, strategy },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid browser provider update payload." },
      { status: 400 },
    );
  }

  const prisma = getPrisma();

  if (parsed.data.strategy) {
    await prisma.jarvisSettings
      .upsert({
        where: { id: "default" },
        create: {
          id: "default",
          browserProviderStrategy: parsed.data.strategy,
        },
        update: { browserProviderStrategy: parsed.data.strategy },
      })
      .catch(() => {});
  }

  if (parsed.data.provider) {
    await prisma.browserProviderConfig.upsert({
      where: {
        tenantId_provider: {
          tenantId: "default",
          provider: parsed.data.provider,
        },
      },
      create: {
        provider: parsed.data.provider,
        enabled: parsed.data.enabled ?? true,
        priority: parsed.data.priority ?? 50,
        monthlyBudgetMicros: parsed.data.monthlyBudgetMicros ?? 5_000_000,
      },
      update: {
        ...(parsed.data.enabled !== undefined
          ? { enabled: parsed.data.enabled }
          : {}),
        ...(parsed.data.priority !== undefined
          ? { priority: parsed.data.priority }
          : {}),
        ...(parsed.data.monthlyBudgetMicros !== undefined
          ? { monthlyBudgetMicros: parsed.data.monthlyBudgetMicros }
          : {}),
        ...(parsed.data.resetBreaker
          ? { breakerUntil: null, failureCount: 0 }
          : {}),
      },
    });
  }

  const [providers, settings] = await Promise.all([
    listBrowserProviderStatuses(),
    getJarvisSettings().catch(() => null),
  ]);

  return NextResponse.json(
    {
      ok: true,
      providers,
      strategy:
        (settings as { browserProviderStrategy?: string } | null)
          ?.browserProviderStrategy ?? "smart",
    },
    { status: 200 },
  );
}
