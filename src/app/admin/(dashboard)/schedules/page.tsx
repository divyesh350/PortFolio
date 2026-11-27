/**
 * @file page.tsx
 * @description Server Component route for /admin/schedules Scheduled Jobs Control Center.
 *              Loads telemetry counts, system automation jobs, schedule windows, reminders,
 *              and CronRunLog entries cleanly serialized for interactive client management.
 *
 * @responsibilities
 * - Enforce admin authentication via requireAdminSession().
 * - Aggregate schedule hub data via loadSchedulesHubData().
 * - Serialize Date fields safely for client hydration.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/schedules-hub-service.ts: loadSchedulesHubData
 * - src/components/admin/schedules/schedules-dashboard.tsx: SchedulesDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/schedules)
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { requireAdminSession } from "@/server/auth/session";
import { loadSchedulesHubData } from "@/server/jarvis/schedules-hub-service";
import {
  SchedulesDashboard,
  type SchedulesHubClientData,
} from "@/components/admin/schedules/schedules-dashboard";

export const metadata = {
  title: "Scheduled Jobs Hub | Admin Dashboard",
};

export default async function AdminSchedulesPage() {
  await requireAdminSession();

  const raw = await loadSchedulesHubData();

  const serialized: SchedulesHubClientData = {
    telemetry: raw.telemetry,
    executionEngines: raw.executionEngines,
    systemJobs: raw.systemJobs.map((j) => ({
      ...j,
      engine: j.engine ?? "qstash",
      lastRunAt: j.lastRunAt ? new Date(j.lastRunAt).toISOString() : null,
    })),
    scheduleWindows: raw.scheduleWindows.map((w) => ({
      id: w.id,
      name: w.name,
      kind: w.kind,
      weekdays: w.weekdays,
      startTime: w.startTime,
      endTime: w.endTime,
      voiceBriefing: Boolean(w.voiceBriefing),
      isActive: w.isActive,
      isPaused: w.isPaused,
      rationale: w.rationale ?? null,
      lastRunAt: w.lastRunAt ? new Date(w.lastRunAt).toISOString() : null,
      lastRunStatus: w.lastRunStatus ?? null,
      lastSummary: w.lastSummary ?? null,
    })),
    reminders: raw.reminders.map((r) => ({
      id: r.id,
      title: r.title ?? null,
      message: r.message ?? "",
      dueAt: new Date(r.dueAt).toISOString(),
      recurrence: r.recurrence,
      isCompleted: r.isCompleted,
      isPaused: r.isPaused,
      rationale: r.rationale ?? null,
      lastRunAt: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
      lastRunStatus: r.lastRunStatus ?? null,
      lastSummary: r.lastSummary ?? null,
    })),
    recentLogs: raw.recentLogs.map((log) => ({
      id: log.id,
      jobKey: log.jobKey,
      jobKind: log.jobKind,
      engine: log.engine ?? "qstash",
      status: log.status,
      summary: log.summary ?? null,
      latencyMs: log.latencyMs ?? null,
      ranAt: new Date(log.ranAt).toISOString(),
    })),
  };

  return <SchedulesDashboard initialData={serialized} />;
}
