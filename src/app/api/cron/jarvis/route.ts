/**
 * @file route.ts
 * @description Vercel Cron endpoint for scheduled JARVIS briefings and reminder dispatches.
 *              Guarded by CRON_SECRET authorization header or query parameter.
 *              Evaluates Asia/Kolkata schedule windows and records sent briefings idempotently.
 *
 * @responsibilities
 * - Validate CRON_SECRET bearer token or query secret.
 * - Trigger executeCronDispatcher to evaluate due briefings and reminders.
 * - Return JSON payload detailing dispatched vs skipped briefings.
 *
 * @dependencies
 * - src/server/jarvis/briefing-dispatcher.ts: Dispatcher logic
 *
 * @usedBy
 * - Vercel Cron (schedule defined in vercel.json)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { NextRequest, NextResponse } from "next/server";
import {
  type BriefingKind,
  executeCronDispatcher,
} from "@/server/jarvis/briefing-dispatcher";

export const maxDuration = 60; // Allow sufficient serverless execution for summaries & LLM reasoning calls

export async function GET(req: NextRequest) {
  // 1. Guard: Check CRON_SECRET
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;

  const url = new URL(req.url);
  const querySecret = url.searchParams.get("secret");
  const providedSecret = bearerToken || querySecret;

  if (!expectedSecret || providedSecret !== expectedSecret) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // 2. Optional forced kind for manual triggers or diagnostics (?kind=morning)
  const forcedKindParam = url.searchParams.get("kind") as BriefingKind | null;
  const validKinds: BriefingKind[] = [
    "morning",
    "gym",
    "study",
    "weekly_review",
  ];
  const forcedKind =
    forcedKindParam && validKinds.includes(forcedKindParam)
      ? forcedKindParam
      : undefined;

  try {
    const result = await executeCronDispatcher({ forcedKind });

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
