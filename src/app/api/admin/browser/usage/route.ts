/**
 * @file route.ts
 * @description Monthly browser usage for Career: sessions per site, success rate, units.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma, isPrismaMissingSchemaError } from "@/server/db/prisma";
import { listBrowserProviderStatuses } from "@/server/jarvis/browser/provider-router";
import { istYearMonth } from "@/server/jarvis/browser/site-policy";
import { summarizeBrowserUsage } from "@/server/jarvis/browser/usage";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const month = istYearMonth();
  const start = new Date(`${month}-01T00:00:00+05:30`);
  const [rows, settings, providers] = await Promise.all([
    getPrisma()
      .browserSession.findMany({
        where: { startedAt: { gte: start } },
        select: { site: true, status: true, unitsEstimate: true },
      })
      .catch((err) => {
        if (isPrismaMissingSchemaError(err)) return [];
        throw err;
      }),
    getJarvisSettings(),
    listBrowserProviderStatuses().catch(() => []),
  ]);
  return NextResponse.json({
    ...summarizeBrowserUsage(rows, month),
    monthlyUnitCap: settings.browserMonthlyUnitCap ?? 15000,
    killSwitch: settings.browserKillSwitch === true,
    providers,
  });
}
