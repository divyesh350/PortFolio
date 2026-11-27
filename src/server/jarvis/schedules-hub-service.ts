/**
 * @file schedules-hub-service.ts
 * @description Server aggregator for the Scheduled Jobs Control Center (/admin/schedules).
 *              Combines system automation jobs, ScheduleWindow rows, pending Reminder rows,
 *              and CronRunLog telemetry without violating Next.js route.ts export rules.
 *
 * @responsibilities
 * - Aggregate telemetry counts (activeCount, pausedCount, sendsMessagesCount).
 * - Combine system job settings states with latest CronRunLog execution rows.
 * - Return typed descriptors for both API routes and Server Components.
 *
 * @dependencies
 * - src/server/jarvis/cron-log-repository.ts: listCronRunLogs
 * - src/server/jarvis/profile-repository.ts: listScheduleWindows
 * - src/server/jarvis/reminder-repository.ts: listReminders
 * - src/server/jarvis/voice-settings-repository.ts: getJarvisSettings
 *
 * @usedBy
 * - src/app/api/admin/schedules/route.ts
 * - src/app/admin/(dashboard)/schedules/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { listCronRunLogs, type CronRunEngine } from "./cron-log-repository";
import {
  getInngestMonthlyUsage,
  type InngestUsageSnapshot,
} from "./jobs/execution-router";
import { listScheduleWindows } from "./profile-repository";
import { listReminders } from "./reminder-repository";
import { getIstDateKey } from "./usage-log";
import {
  DEFAULT_SYSTEM_JOB_STATES,
  getJarvisSettings,
} from "./voice-settings-repository";

export interface SystemJobDescriptor {
  jobKey:
    | "system:qstash_tick"
    | "system:proactive_nudges"
    | "system:memory_compactor"
    | "system:job_scout"
    | "system:self_trainer";
  title: string;
  rationale: string;
  scheduleLabel: string;
  endpointBadge: string;
  engine: CronRunEngine;
  pausable: boolean;
  pauseSettingKey:
    | "proactiveNudgesPaused"
    | "memoryCompactorPaused"
    | "jobScoutPaused"
    | "selfTrainerPaused"
    | null;
  isPaused: boolean;
  sendsMessages: boolean;
  deliveryChannels: Array<"Telegram" | "Voice" | "Web Alert">;
  lastRunAt: Date | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}

export interface ExecutionEnginesSummary {
  qstashDailyPulseCount: number;
  qstashDailyLimit: number;
  inngest: InngestUsageSnapshot;
}

export interface SchedulesHubDeps {
  getSettings?: typeof getJarvisSettings;
  listWindows?: typeof listScheduleWindows;
  listPendingReminders?: typeof listReminders;
  listLogs?: typeof listCronRunLogs;
  getInngestUsage?: typeof getInngestMonthlyUsage;
  now?: Date;
}

export async function loadSchedulesHubData(deps?: SchedulesHubDeps) {
  const now = deps?.now ?? new Date();
  const [settings, windows, reminders, logs, inngestUsage] = await Promise.all([
    (deps?.getSettings ?? getJarvisSettings)(),
    (deps?.listWindows ?? listScheduleWindows)(true),
    (deps?.listPendingReminders ?? listReminders)("pending"),
    (deps?.listLogs ?? listCronRunLogs)({ limit: 120 }),
    (deps?.getInngestUsage ?? getInngestMonthlyUsage)({ now }),
  ]);

  const states = settings.systemJobStates ?? DEFAULT_SYSTEM_JOB_STATES;
  const latest = logs.latestByJobKey;
  const todayIst = getIstDateKey(now);

  const qstashDailyPulseCount = logs.recentLogs.filter((log) => {
    const isQstashEngine = (log.engine ?? "qstash") === "qstash";
    const isTick = log.jobKey === "system:qstash_tick";
    return (
      isQstashEngine &&
      isTick &&
      getIstDateKey(new Date(log.ranAt)) === todayIst
    );
  }).length;

  const systemJobs: SystemJobDescriptor[] = [
    {
      jobKey: "system:qstash_tick",
      title: "15-Minute Command Tick",
      rationale:
        "Master QStash heartbeat evaluating active IST schedule windows and due reminders every 15 minutes.",
      scheduleLabel: "Every 15 minutes (24/7 IST)",
      endpointBadge: "POST /api/cron/jarvis · */15 * * * *",
      engine: "qstash",
      pausable: false,
      pauseSettingKey: null,
      isPaused: false,
      sendsMessages: true,
      deliveryChannels: ["Telegram", "Web Alert"],
      lastRunAt: latest["system:qstash_tick"]?.ranAt ?? null,
      lastRunStatus: latest["system:qstash_tick"]?.status ?? null,
      lastSummary: latest["system:qstash_tick"]?.summary ?? null,
    },
    {
      jobKey: "system:proactive_nudges",
      title: "Proactive Task & Habit Nudges",
      rationale:
        "Monitors due/overdue tasks and evening unlogged habits to dispatch daily-deduped Telegram + Web alerts.",
      scheduleLabel: "Evaluated on 15m tick (daily deduped)",
      endpointBadge: "proactive-nudge-service.ts",
      engine: "qstash",
      pausable: true,
      pauseSettingKey: "proactiveNudgesPaused",
      isPaused: states.proactiveNudgesPaused,
      sendsMessages: true,
      deliveryChannels: ["Telegram", "Web Alert"],
      lastRunAt: latest["system:proactive_nudges"]?.ranAt ?? null,
      lastRunStatus: latest["system:proactive_nudges"]?.status ?? null,
      lastSummary: latest["system:proactive_nudges"]?.summary ?? null,
    },
    {
      jobKey: "system:memory_compactor",
      title: "Nightly Memory Compactor",
      rationale:
        "Clusters active KnowledgeEmbedding facts (cosine >= 0.82) per category and merges duplicates cleanly.",
      scheduleLabel: "Daily at 02:30 IST",
      endpointBadge: "jarvis/brain.compact · 02:30 IST",
      engine: "inngest",
      pausable: true,
      pauseSettingKey: "memoryCompactorPaused",
      isPaused: states.memoryCompactorPaused,
      sendsMessages: false,
      deliveryChannels: [],
      lastRunAt: latest["system:memory_compactor"]?.ranAt ?? null,
      lastRunStatus: latest["system:memory_compactor"]?.status ?? null,
      lastSummary: latest["system:memory_compactor"]?.summary ?? null,
    },
    {
      jobKey: "system:self_trainer",
      title: "Living Self-Training Compiler",
      rationale:
        "Compiles Resume, Brain RAG facts, PersonaRules & feedback into jarvis-master-dossier.md and ChatML SFT/DPO datasets.",
      scheduleLabel: "Daily at 03:00 IST + Resume Sync",
      endpointBadge: "jarvis/training.compile · 03:00 IST",
      engine: "inngest",
      pausable: true,
      pauseSettingKey: "selfTrainerPaused",
      isPaused: Boolean(states.selfTrainerPaused),
      sendsMessages: false,
      deliveryChannels: [],
      lastRunAt: latest["system:self_trainer"]?.ranAt ?? null,
      lastRunStatus: latest["system:self_trainer"]?.status ?? null,
      lastSummary: latest["system:self_trainer"]?.summary ?? null,
    },
    {
      jobKey: "system:job_scout",
      title: "Daily Career Page Job Scout",
      rationale:
        "Searches direct company career pages & clean ATS portals against active Resume and queues top matches.",
      scheduleLabel: "Daily at 08:30 IST",
      endpointBadge: "jarvis/jobs.scout · 08:30 IST",
      engine: "inngest",
      pausable: true,
      pauseSettingKey: "jobScoutPaused",
      isPaused: states.jobScoutPaused,
      sendsMessages: true,
      deliveryChannels: ["Telegram", "Web Alert"],
      lastRunAt: latest["system:job_scout"]?.ranAt ?? null,
      lastRunStatus: latest["system:job_scout"]?.status ?? null,
      lastSummary: latest["system:job_scout"]?.summary ?? null,
    },
  ];

  const enrichedWindows = windows.map((w) => {
    const log = latest[`window:${w.id}`];
    return {
      ...w,
      isPaused: Boolean(w.isPaused),
      lastRunAt: log?.ranAt ?? w.lastRunAt ?? null,
      lastRunStatus: log?.status ?? w.lastRunStatus ?? null,
      lastSummary: log?.summary ?? null,
    };
  });

  const enrichedReminders = reminders.map((r) => {
    const log = latest[`reminder:${r.id}`];
    return {
      ...r,
      isPaused: Boolean(r.isPaused),
      lastRunAt: log?.ranAt ?? r.lastDispatchedAt ?? null,
      lastRunStatus: log?.status ?? null,
      lastSummary: log?.summary ?? null,
    };
  });

  const activeCount =
    systemJobs.filter((j) => !j.isPaused).length +
    enrichedWindows.filter((w) => w.isActive && !w.isPaused).length +
    enrichedReminders.filter((r) => !r.isCompleted && !r.isPaused).length;

  const pausedCount =
    systemJobs.filter((j) => j.isPaused).length +
    enrichedWindows.filter((w) => !w.isActive || w.isPaused).length +
    enrichedReminders.filter((r) => r.isPaused).length;

  const sendsMessagesCount =
    systemJobs.filter((j) => j.sendsMessages).length +
    enrichedWindows.length +
    enrichedReminders.length;

  return {
    telemetry: {
      activeCount,
      pausedCount,
      sendsMessagesCount,
    },
    executionEngines: {
      qstashDailyPulseCount,
      qstashDailyLimit: 1000,
      inngest: inngestUsage,
    },
    systemJobs,
    scheduleWindows: enrichedWindows,
    reminders: enrichedReminders,
    recentLogs: logs.recentLogs.slice(0, 30),
  };
}
