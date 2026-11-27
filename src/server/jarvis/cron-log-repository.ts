/**
 * @file cron-log-repository.ts
 * @description Persistence and query helpers for CronRunLog execution audit entries.
 *              Tracks every system cron tick, memory compactor run, job scout run,
 *              ScheduleWindow dispatch, and Reminder dispatch with status and latency.
 *
 * @responsibilities
 * - Insert CronRunLog rows safely (no-op when injected unit-test Prisma mocks omit cronRunLog).
 * - Query the latest execution log per jobKey and recent log timeline for /admin/schedules.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/app/api/cron/jarvis/route.ts
 * - src/app/api/admin/schedules/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { getPrisma } from "@/server/db/prisma";

export type CronJobKind = "system" | "schedule_window" | "reminder";
export type CronRunStatus = "ok" | "skipped" | "error";
export type CronRunEngine = "qstash" | "inngest" | "manual";

export interface CronRunLogRecord {
  id: string;
  jobKey: string;
  jobKind: string;
  engine?: string;
  status: string;
  summary: string | null;
  latencyMs: number | null;
  ranAt: Date;
}

export interface CronRunLogPrismaClient {
  cronRunLog?: {
    create(args: { data: unknown }): Promise<CronRunLogRecord>;
    findMany(args?: unknown): Promise<CronRunLogRecord[]>;
  };
}

/**
 * Records a CronRunLog audit entry for a system job, ScheduleWindow, or Reminder.
 * Fails silently when the injected client omits `cronRunLog` (database-free unit tests).
 */
export async function recordCronRun(
  input: {
    jobKey: string;
    jobKind: CronJobKind;
    engine?: CronRunEngine;
    status: CronRunStatus;
    summary?: string | null;
    latencyMs?: number | null;
    ranAt?: Date;
  },
  client?: CronRunLogPrismaClient | null,
): Promise<CronRunLogRecord | null> {
  if (client === null) {
    return null;
  }

  let prisma: CronRunLogPrismaClient;
  try {
    prisma =
      client === undefined
        ? (getPrisma() as unknown as CronRunLogPrismaClient)
        : client;
  } catch {
    return null;
  }

  if (!prisma?.cronRunLog) {
    return null;
  }

  try {
    return await prisma.cronRunLog.create({
      data: {
        jobKey: input.jobKey,
        jobKind: input.jobKind,
        engine: input.engine ?? "qstash",
        status: input.status,
        summary: input.summary?.trim().slice(0, 500) || null,
        latencyMs:
          typeof input.latencyMs === "number" &&
          Number.isFinite(input.latencyMs)
            ? Math.max(0, Math.round(input.latencyMs))
            : null,
        ...(input.ranAt ? { ranAt: input.ranAt } : {}),
      },
    });
  } catch (err) {
    console.warn("[CronRunLog] Failed to persist run log:", err);
    return null;
  }
}

/**
 * Fetches recent CronRunLog records and indexes the newest entry per jobKey.
 */
export async function listCronRunLogs(
  options?: {
    jobKeys?: string[];
    limit?: number;
  },
  client?: CronRunLogPrismaClient,
): Promise<{
  recentLogs: CronRunLogRecord[];
  latestByJobKey: Record<string, CronRunLogRecord>;
}> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as CronRunLogPrismaClient)
      : client;

  if (!prisma.cronRunLog) {
    return { recentLogs: [], latestByJobKey: {} };
  }

  const recentLogs = await prisma.cronRunLog.findMany({
    where:
      options?.jobKeys && options.jobKeys.length > 0
        ? { jobKey: { in: options.jobKeys } }
        : undefined,
    orderBy: { ranAt: "desc" },
    take: options?.limit ?? 150,
  });

  const latestByJobKey: Record<string, CronRunLogRecord> = {};
  for (const row of recentLogs) {
    if (!latestByJobKey[row.jobKey]) {
      latestByJobKey[row.jobKey] = row;
    }
  }

  return { recentLogs, latestByJobKey };
}
