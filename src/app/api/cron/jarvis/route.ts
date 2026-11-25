/**
 * @file route.ts
 * @description QStash and manual cron endpoint for scheduled JARVIS ScheduleWindow notifications
 *              and due reminder dispatches on a 15-minute tick.
 *              GET is guarded by CRON_SECRET; POST verifies QStash Upstash-Signature.
 *
 * @responsibilities
 * - Validate CRON_SECRET bearer token on GET (manual / legacy triggers).
 * - Verify QStash JWT signature on POST using signing keys from settings or env.
 * - Trigger executeCronDispatcher to evaluate active ScheduleWindows and due reminders.
 * - Return JSON payload detailing dispatched vs skipped windows.
 *
 * @dependencies
 * - src/server/jarvis/briefing-dispatcher.ts: Dispatcher logic
 * - src/server/jarvis/qstash-verify.ts: QStash signature verification
 *
 * @usedBy
 * - Upstash QStash schedule (every 15 minutes)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { NextRequest, NextResponse } from "next/server";
import { executeCronDispatcher } from "@/server/jarvis/briefing-dispatcher";
import { verifyQStashCronRequest } from "@/server/jarvis/qstash-verify";
import { recordApiUsage } from "@/server/jarvis/usage-log";

export const maxDuration = 60;

async function runDispatcher(req: NextRequest) {
  const startTime = performance.now();
  const url = new URL(req.url);
  const windowId = url.searchParams.get("windowId")?.trim() || undefined;

  const result = await executeCronDispatcher({ windowId });
  const dispatched =
    result.briefingsDispatched.length + result.remindersProcessed;

  recordApiUsage({
    surface: "qstash",
    operation: "tick",
    provider: "qstash",
    model: "jarvis-cron",
    latencyMs: Math.round(performance.now() - startTime),
    statusCode: 200,
    errorMessage: `dispatched=${dispatched}`,
  });

  return NextResponse.json({
    success: true,
    timestamp: new Date().toISOString(),
    ...result,
  });
}

export async function GET(req: NextRequest) {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;

  if (!expectedSecret || !bearerToken || bearerToken !== expectedSecret) {
    recordApiUsage({
      surface: "qstash",
      operation: "tick",
      provider: "qstash",
      model: "jarvis-cron",
      latencyMs: 0,
      statusCode: 401,
      errorMessage: "unauthorized_get",
    });
    return new NextResponse("Unauthorized", { status: 401 });
  }

  try {
    return await runDispatcher(req);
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

export async function POST(req: NextRequest) {
  const signature = req.headers.get("upstash-signature") ?? "";
  const body = await req.text();
  const verificationUrl = req.url;

  const isValid = await verifyQStashCronRequest({
    body,
    signature,
    url: verificationUrl,
  });

  if (!isValid) {
    recordApiUsage({
      surface: "qstash",
      operation: "tick",
      provider: "qstash",
      model: "jarvis-cron",
      latencyMs: 0,
      statusCode: 401,
      errorMessage: "unauthorized_post",
    });
    return new NextResponse("Unauthorized", { status: 401 });
  }

  try {
    return await runDispatcher(req);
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
