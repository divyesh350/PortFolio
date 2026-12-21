export interface SerializedSystemJob {
  jobKey: string;
  title: string;
  rationale: string;
  scheduleLabel: string;
  endpointBadge: string;
  engine: string;
  pausable: boolean;
  pauseSettingKey: string | null;
  isPaused: boolean;
  sendsMessages: boolean;
  deliveryChannels: string[];
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}
export interface SerializedScheduleWindow {
  id: string;
  name: string;
  kind: string;
  weekdays: string[];
  startTime: string;
  endTime: string | null;
  voiceBriefing: boolean;
  isActive: boolean;
  isPaused: boolean;
  rationale: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}
export interface SerializedReminder {
  id: string;
  title: string | null;
  message: string;
  dueAt: string;
  recurrence: string;
  isCompleted: boolean;
  isPaused: boolean;
  rationale: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}
export interface SerializedCronLog {
  id: string;
  jobKey: string;
  jobKind: string;
  engine: string;
  status: string;
  summary: string | null;
  latencyMs: number | null;
  ranAt: string;
}
export interface SerializedExecutionEngines {
  qstashDailyPulseCount: number;
  qstashDailyLimit: number;
  inngest: {
    monthKey: string;
    redisKey: string;
    usedSteps: number;
    limit: number;
    failoverThreshold: number;
    percentUsed: number;
    overFailoverLimit: boolean;
    configured: boolean;
  };
}
export interface SchedulesHubClientData {
  telemetry: {
    activeCount: number;
    pausedCount: number;
    sendsMessagesCount: number;
  };
  executionEngines: SerializedExecutionEngines;
  systemJobs: SerializedSystemJob[];
  scheduleWindows: SerializedScheduleWindow[];
  reminders: SerializedReminder[];
  recentLogs: SerializedCronLog[];
}
export const WEEKDAY_OPTIONS = [
  { key: "mon", label: "Mon" },
  { key: "tue", label: "Tue" },
  { key: "wed", label: "Wed" },
  { key: "thu", label: "Thu" },
  { key: "fri", label: "Fri" },
  { key: "sat", label: "Sat" },
  { key: "sun", label: "Sun" },
];
export function engineBadgeMeta(engine?: string | null): {
  label: string;
  classes: string;
} {
  if (engine === "inngest") {
    return {
      label: "Inngest",
      classes: "border-line-strong bg-ink/10 text-ink",
    };
  }
  if (engine === "manual") {
    return {
      label: "Manual",
      classes: "border-line bg-bg text-ink-soft",
    };
  }
  return {
    label: "QStash",
    classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
  };
}
export function statusBadgeClasses(status: string | null): string {
  if (status === "ok") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (status === "skipped") {
    return "border-line-strong bg-cd-surface-2 text-ink";
  }
  if (status === "error") {
    return "border-red/50 bg-red/15 text-red";
  }
  return "border-line bg-bg text-mute";
}
