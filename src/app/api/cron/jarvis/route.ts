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
import { verifyBearerSecret } from "@/server/auth/timing-safe";
import {
  executeCronDispatcher,
  getKolkataTimeInfo,
} from "@/server/jarvis/briefing-dispatcher";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import { verifyQStashCronRequest } from "@/server/jarvis/qstash-verify";
import { getIstDateKey, recordApiUsage } from "@/server/jarvis/usage-log";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

export const maxDuration = 60;

async function runDispatcher(req: NextRequest) {
  const startTime = performance.now();
  const url = new URL(req.url);
  const windowId = url.searchParams.get("windowId")?.trim() || undefined;
  const now = new Date();
  const timeInfo = getKolkataTimeInfo(now);

  const result = await executeCronDispatcher({ windowId, now });
  const dispatched =
    result.briefingsDispatched.length +
    result.remindersProcessed +
    result.nudgesDispatched;

  const latencyMs = Math.round(performance.now() - startTime);

  recordApiUsage({
    surface: "qstash",
    operation: "tick",
    provider: "qstash",
    model: "jarvis-cron",
    latencyMs,
    statusCode: 200,
    errorMessage: `dispatched=${dispatched}`,
  });

  await recordCronRun({
    jobKey: "system:qstash_tick",
    jobKind: "system",
    engine: "qstash",
    status: "ok",
    summary: `windows=${result.briefingsDispatched.length}, reminders=${result.remindersProcessed}, nudges=${result.nudgesDispatched}`,
    latencyMs,
    ranAt: now,
  });

  // Check IST daily windows when running on the 15-min tick (non-targeted)
  if (!windowId) {
    const settings = await getJarvisSettings().catch(() => null);
    // 02:30 IST window [02:30, 02:44] -> Nightly Memory Compactor
    if (timeInfo.hour === 2 && timeInfo.minute >= 30 && timeInfo.minute < 45) {
      if (settings?.systemJobStates?.memoryCompactorPaused) {
        await recordCronRun({
          jobKey: "system:memory_compactor",
          jobKind: "system",
          engine: "qstash",
          status: "skipped",
          summary: "Memory compactor paused on /admin/schedules",
          latencyMs: 0,
          ranAt: now,
        });
      } else {
        await dispatchJarvisJob("memory_compactor", {
          triggerSource: "qstash",
          istDate: getIstDateKey(now),
        }).catch((err) => {
          console.warn(
            "[Cron Route] Nightly memory compactor dispatch failed:",
            err,
          );
        });
      }
    }
    // 03:00 IST window [03:00, 03:14] -> Living Self-Training Compiler
    if (timeInfo.hour === 3 && timeInfo.minute >= 0 && timeInfo.minute < 15) {
      if (settings?.systemJobStates?.selfTrainerPaused) {
        await recordCronRun({
          jobKey: "system:self_trainer",
          jobKind: "system",
          engine: "qstash",
          status: "skipped",
          summary: "Living Self-Training Compiler paused on /admin/schedules",
          latencyMs: 0,
          ranAt: now,
        });
      } else {
        await dispatchJarvisJob("self_trainer", {
          triggerSource: "qstash",
          istDate: getIstDateKey(now),
        }).catch((err) => {
          console.warn("[Cron Route] Self-trainer dispatch failed:", err);
        });
      }
    }
    // 06:30 IST window [06:30, 06:44] -> Browser Login & 24h Session Vault Health Sweep
    if (timeInfo.hour === 6 && timeInfo.minute >= 30 && timeInfo.minute < 45) {
      await dispatchJarvisJob("browser_login_health", {
        triggerSource: "qstash",
        istDate: getIstDateKey(now),
      }).catch((err) => {
        console.warn("[Cron Route] Browser login health dispatch failed:", err);
      });
    }
    // 08:30 IST window [08:30, 08:44] -> Daily Career Page Job Scout
    if (timeInfo.hour === 8 && timeInfo.minute >= 30 && timeInfo.minute < 45) {
      if (settings?.systemJobStates?.jobScoutPaused) {
        await recordCronRun({
          jobKey: "system:job_scout",
          jobKind: "system",
          engine: "qstash",
          status: "skipped",
          summary: "Job scout paused on /admin/schedules",
          latencyMs: 0,
          ranAt: now,
        });
      } else {
        await dispatchJarvisJob("job_scout", {
          triggerSource: "qstash",
          istDate: getIstDateKey(now),
        }).catch((err) => {
          console.warn(
            "[Cron Route] Daily career page job scout dispatch failed:",
            err,
          );
        });
      }
    }
  }

  return NextResponse.json({
    success: true,
    timestamp: new Date().toISOString(),
    ...result,
  });
}

export async function GET(req: NextRequest) {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");

  if (!verifyBearerSecret(authHeader, expectedSecret)) {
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
        error: "Cron dispatcher execution failed.",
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
        error: "Cron dispatcher execution failed.",
      },
      { status: 500 },
    );
  }
}
