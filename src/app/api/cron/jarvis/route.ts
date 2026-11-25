/**
 * @file route.ts
 * @description Vercel Cron endpoint for scheduled JARVIS ScheduleWindow notifications
 *              and due reminder dispatches on a single 15-minute cron tick.
 *              Guarded by CRON_SECRET Authorization bearer header only.
 *
 * @responsibilities
 * - Validate CRON_SECRET bearer token (no query-string secret).
 * - Trigger executeCronDispatcher to evaluate active ScheduleWindows and due reminders.
 * - Return JSON payload detailing dispatched vs skipped windows.
 *
 * @dependencies
 * - src/server/jarvis/briefing-dispatcher.ts: Dispatcher logic
 *
 * @usedBy
 * - Vercel Cron (15-minute schedule defined in vercel.json)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { NextRequest, NextResponse } from "next/server";
import { executeCronDispatcher } from "@/server/jarvis/briefing-dispatcher";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  // 1. Guard: Check CRON_SECRET
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;

  if (!expectedSecret || !bearerToken || bearerToken !== expectedSecret) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // 2. Optional manual trigger targeting a specific ScheduleWindow ID (?windowId=...)
  const url = new URL(req.url);
  const windowId = url.searchParams.get("windowId")?.trim() || undefined;

  try {
    const result = await executeCronDispatcher({ windowId });

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      ...result,
    });
  } catch (err: unknown) {
    console.error("[Cron Route] Dispatcher execution error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
