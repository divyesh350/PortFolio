/**
 * @file route.ts
 * @description Unified Scheduled Jobs Control Center API (/api/admin/schedules).
 *              Aggregates system automation jobs, ScheduleWindow rows, Reminder rows,
 *              and CronRunLog execution history; supports Pause/Resume toggles, editing,
 *              deletion, and manual 1-click "Run Now" triggers.
 *
 * @responsibilities
 * - GET: Return telemetry counts (active, paused, sendsMessages), 4 system jobs, ScheduleWindows,
 *   active/pending Reminders, and recent CronRunLog records.
 * - PATCH: Pause/resume or edit a system job, ScheduleWindow, or Reminder.
 * - POST: Manually trigger a single job ("Run Now") and record CronRunLog, or create a window/reminder.
 * - DELETE: Delete a ScheduleWindow or Reminder cleanly.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Payload validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/briefing-dispatcher.ts: executeCronDispatcher
 * - src/server/jarvis/cron-log-repository.ts: recordCronRun
 * - src/server/jarvis/schedules-hub-service.ts: loadSchedulesHubData
 * - src/server/jarvis/hot-cache.ts: invalidateProfileHotCache
 * - src/server/jarvis/profile-repository.ts: normalizeWeekdays, upsertScheduleWindow
 * - src/server/jarvis/reminder-repository.ts: createReminder, deleteReminder
 * - src/server/jarvis/voice-settings-repository.ts: updateSystemJobStates
 *
 * @usedBy
 * - src/app/admin/(dashboard)/schedules/page.tsx
 * - src/components/admin/schedules/schedules-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { executeCronDispatcher } from "@/server/jarvis/briefing-dispatcher";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { invalidateProfileHotCache } from "@/server/jarvis/hot-cache";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import {
  normalizeWeekdays,
  upsertScheduleWindow,
} from "@/server/jarvis/profile-repository";
import {
  createReminder,
  deleteReminder,
} from "@/server/jarvis/reminder-repository";
import { loadSchedulesHubData } from "@/server/jarvis/schedules-hub-service";
import { updateSystemJobStates } from "@/server/jarvis/voice-settings-repository";

export const maxDuration = 60;

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const data = await loadSchedulesHubData();
    return NextResponse.json(data);
  } catch (err) {
    console.error("[GET /api/admin/schedules] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load scheduled jobs." },
      { status: 500 },
    );
  }
}

const patchScheduleSchema = z.discriminatedUnion("targetType", [
  z.object({
    targetType: z.literal("system"),
    pauseSettingKey: z.enum([
      "proactiveNudgesPaused",
      "memoryCompactorPaused",
      "jobScoutPaused",
      "selfTrainerPaused",
    ]),
    isPaused: z.boolean(),
  }),
  z.object({
    targetType: z.literal("schedule_window"),
    id: z.string().min(1),
    isPaused: z.boolean().optional(),
    isActive: z.boolean().optional(),
    name: z.string().trim().min(1).optional(),
    weekdays: z.array(z.string().trim().min(1)).min(1).optional(),
    startTime: z
      .string()
      .trim()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
      .optional(),
    endTime: z
      .string()
      .trim()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
      .nullable()
      .optional(),
    voiceBriefing: z.boolean().optional(),
    rationale: z.string().trim().nullable().optional(),
  }),
  z.object({
    targetType: z.literal("reminder"),
    id: z.string().min(1),
    isPaused: z.boolean().optional(),
    title: z.string().trim().min(1).optional(),
    message: z.string().trim().min(1).optional(),
    dueAt: z.string().optional(),
    recurrence: z.enum(["once", "daily", "weekly"]).optional(),
    rationale: z.string().trim().nullable().optional(),
  }),
]);

export async function PATCH(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid update payload." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    const data = parsed.data;

    if (data.targetType === "system") {
      await updateSystemJobStates({
        [data.pauseSettingKey]: data.isPaused,
      });
    } else if (data.targetType === "schedule_window") {
      await prisma.scheduleWindow.update({
        where: { id: data.id },
        data: {
          ...(data.isPaused !== undefined ? { isPaused: data.isPaused } : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.weekdays !== undefined
            ? { weekdays: normalizeWeekdays(data.weekdays) }
            : {}),
          ...(data.startTime !== undefined
            ? { startTime: data.startTime }
            : {}),
          ...(data.endTime !== undefined ? { endTime: data.endTime } : {}),
          ...(data.voiceBriefing !== undefined
            ? { voiceBriefing: data.voiceBriefing }
            : {}),
          ...(data.rationale !== undefined
            ? { rationale: data.rationale }
            : {}),
        },
      });
      await invalidateProfileHotCache().catch(() => {});
    } else {
      await prisma.reminder.update({
        where: { id: data.id },
        data: {
          ...(data.isPaused !== undefined ? { isPaused: data.isPaused } : {}),
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.message !== undefined ? { message: data.message } : {}),
          ...(data.dueAt !== undefined ? { dueAt: new Date(data.dueAt) } : {}),
          ...(data.recurrence !== undefined
            ? { recurrence: data.recurrence }
            : {}),
          ...(data.rationale !== undefined
            ? { rationale: data.rationale }
            : {}),
        },
      });
    }

    const updated = await loadSchedulesHubData();
    return NextResponse.json({ success: true, ...updated });
  } catch (err) {
    console.error("[PATCH /api/admin/schedules] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to update schedule.",
      },
      { status: 500 },
    );
  }
}

const postScheduleSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("run_now"),
    jobKey: z.string().min(1),
  }),
  z.object({
    action: z.literal("create_window"),
    name: z.string().trim().min(1),
    kind: z.string().trim().default("custom"),
    weekdays: z.array(z.string().trim().min(1)).min(1),
    startTime: z
      .string()
      .trim()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
    endTime: z
      .string()
      .trim()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
      .optional(),
    voiceBriefing: z.boolean().default(false),
    rationale: z.string().trim().min(2),
  }),
  z.object({
    action: z.literal("create_reminder"),
    title: z.string().trim().optional(),
    message: z.string().trim().min(1),
    triggerAt: z.string().min(1),
    recurrence: z.enum(["once", "daily", "weekly"]).default("once"),
    rationale: z.string().trim().min(2),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = postScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid action payload." },
      { status: 400 },
    );
  }

  try {
    const payload = parsed.data;
    const now = new Date();
    const startMs = performance.now();

    if (payload.action === "create_window") {
      await upsertScheduleWindow({
        name: payload.name,
        kind: payload.kind,
        weekdays: payload.weekdays,
        startTime: payload.startTime,
        endTime: payload.endTime,
        voiceBriefing: payload.voiceBriefing,
        rationale: payload.rationale,
      });
    } else if (payload.action === "create_reminder") {
      await createReminder({
        title: payload.title,
        message: payload.message,
        triggerAt: payload.triggerAt,
        recurrence: payload.recurrence,
        source: "admin",
        rationale: payload.rationale,
      });
    } else {
      const { jobKey } = payload;
      if (jobKey === "system:qstash_tick") {
        const res = await executeCronDispatcher({ now });
        await recordCronRun({
          jobKey,
          jobKind: "system",
          engine: "manual",
          status: "ok",
          summary: `Manual run: windows=${res.briefingsDispatched.length}, reminders=${res.remindersProcessed}, nudges=${res.nudgesDispatched}`,
          latencyMs: Math.round(performance.now() - startMs),
          ranAt: now,
        });
      } else if (jobKey === "system:proactive_nudges") {
        const res = await executeCronDispatcher({
          now,
          skipReminders: true,
          scheduleWindows: [],
        });
        await recordCronRun({
          jobKey,
          jobKind: "system",
          engine: "manual",
          status: "ok",
          summary: `Manual nudge evaluation: dispatched=${res.nudgesDispatched}`,
          latencyMs: Math.round(performance.now() - startMs),
          ranAt: now,
        });
      } else if (jobKey === "system:memory_compactor") {
        await dispatchJarvisJob("memory_compactor", {
          triggerSource: "manual",
          forceRun: true,
          nowIso: now.toISOString(),
        });
      } else if (jobKey === "system:self_trainer") {
        await dispatchJarvisJob("self_trainer", {
          triggerSource: "manual",
          forceRun: true,
          nowIso: now.toISOString(),
        });
      } else if (jobKey === "system:job_scout") {
        await dispatchJarvisJob("job_scout", {
          triggerSource: "manual",
          forceRun: true,
          nowIso: now.toISOString(),
        });
      } else if (jobKey.startsWith("window:")) {
        const windowId = jobKey.slice("window:".length);
        await executeCronDispatcher({
          windowId,
          forceRunPaused: true,
          skipReminders: true,
          skipProactiveNudges: true,
          now,
        });
      } else if (jobKey.startsWith("reminder:")) {
        const reminderId = jobKey.slice("reminder:".length);
        await executeCronDispatcher({
          reminderId,
          forceRunPaused: true,
          scheduleWindows: [],
          skipProactiveNudges: true,
          now,
        });
      } else {
        return NextResponse.json(
          { error: `Unknown jobKey: ${jobKey}` },
          { status: 400 },
        );
      }
    }

    const updated = await loadSchedulesHubData();
    return NextResponse.json({ success: true, ...updated });
  } catch (err) {
    console.error("[POST /api/admin/schedules] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to run schedule action.",
      },
      { status: 500 },
    );
  }
}

const deleteScheduleSchema = z.object({
  targetType: z.enum(["schedule_window", "reminder"]),
  id: z.string().min(1),
});

export async function DELETE(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = deleteScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid delete payload." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    if (parsed.data.targetType === "schedule_window") {
      await prisma.scheduleWindow.delete({ where: { id: parsed.data.id } });
      await invalidateProfileHotCache().catch(() => {});
    } else {
      await deleteReminder(parsed.data.id);
    }

    const updated = await loadSchedulesHubData();
    return NextResponse.json({ success: true, ...updated });
  } catch (err) {
    console.error("[DELETE /api/admin/schedules] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to delete schedule.",
      },
      { status: 500 },
    );
  }
}
