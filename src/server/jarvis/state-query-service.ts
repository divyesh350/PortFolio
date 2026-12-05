/**
 * @file state-query-service.ts
 * @description Canonical deterministic state summary and zero-LLM state query engine
 *              backing both `/api/admin/state/summary` (`Today` screen + `Chat` context panel)
 *              and `state-query` chat turns so UI and Chat report identical live DB counts.
 *
 * @responsibilities
 * - Aggregate canonical tasks, habits, goals, finance totals, schedules, service health,
 *   hourly error counts, and actionable setup blockers directly from Postgres / repositories.
 * - Answer read-only state queries ("what tasks do I have?", "with complete details, what and all we have")
 *   deterministically without planner fan-out or LLM count invention.
 * - Attach ID-scrubbed Markdown/plain replies and interactive `ActionChip[]` buttons.
 *
 * @dependencies
 * - src/config/personal-info.ts: PERSONAL_INFO
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/default-persona.ts: resolveUserSalutation
 * - src/server/jarvis/finance-repository.ts: getFinanceSummary
 * - src/server/jarvis/habit-repository.ts: getTodayHabitsOverview
 * - src/server/jarvis/life-os/life-os-service.ts: listGoalsTree
 * - src/server/jarvis/money.ts: formatINR
 * - src/server/jarvis/profile-repository.ts: listLifeGoals, listScheduleWindows
 * - src/server/jarvis/provider-secret-service.ts: getIntegrationSettingsStatus, getProviderKeyStatus
 * - src/server/jarvis/service-health.ts: getServiceHealth
 * - src/server/jarvis/task-repository.ts: formatTaskDueDateIst, listTasks
 * - src/server/jarvis/usage-log.ts: getIstDateKey
 * - src/server/jarvis/usage-repository.ts: getApiUsageErrorsBreakdown
 * - src/server/jarvis/formatters/outbound-formatter.ts: ActionChip builders, stripInternalIds
 *
 * @usedBy
 * - src/app/api/admin/state/summary/route.ts
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/graph/workflow.ts
 * - src/app/admin/(dashboard)/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { PERSONAL_INFO } from "@/config/personal-info";
import { getPrisma } from "@/server/db/prisma";
import { resolveUserSalutation } from "./default-persona";
import {
  getFinanceSummary,
  type FinancePrismaClient,
  type FinanceSummaryData,
} from "./finance-repository";
import {
  buildHabitActionChips,
  buildTaskActionChips,
  formatOutboundMessage,
  mergeActionChips,
  stripInternalIds,
  type ActionChip,
} from "./formatters/outbound-formatter";
import {
  getTodayHabitsOverview,
  type HabitItemStatus,
  type HabitPrismaClient,
} from "./habit-repository";
import type { HotJarvisTurnContext } from "./hot-cache";
import { listGoalsTree } from "./life-os/life-os-service";
import { formatINR } from "./money";
import {
  listLifeGoals,
  listScheduleWindows,
  type ProfilePrismaClient,
} from "./profile-repository";
import {
  getProviderKeyStatus,
  getTelegramSettingsStatus,
} from "./provider-secret-service";
import { getServiceHealth } from "./service-health";
import { computeDerivedGoalProgress } from "./state-selectors";
import {
  formatTaskDueDateIst,
  listTasks,
  type TaskPrismaClient,
  type TaskRecord,
} from "./task-repository";
import { getIstDateKey } from "./usage-log";
import { getApiUsageErrorsBreakdown } from "./usage-repository";

export interface StateSummaryGoalItem {
  id: string;
  title: string;
  kind: string;
  horizon: string;
  status: string;
  current: number | null;
  target: number | null;
  unit: string | null;
  progressPct: number | null;
  targetDate: string | null;
  areaTitle: string | null;
}

export interface StateSummaryTaskItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  projectTag: string;
  dueDate: string | null;
  dueLabel: string | null;
  isDueToday: boolean;
  isOverdue: boolean;
}

export interface StateSummarySetupItem {
  id: string;
  label: string;
  detail: string;
  href: string;
  actionLabel: string;
}

export interface StateSummaryPayload {
  dateLabel: string;
  istDateKey: string;
  greeting: string;
  salutation: string;
  goals: {
    total: number;
    activeCount: number;
    items: StateSummaryGoalItem[];
  };
  tasks: {
    openCount: number;
    completedCount: number;
    dueTodayCount: number;
    overdueCount: number;
    open: StateSummaryTaskItem[];
    recentlyCompleted: Array<{
      id: string;
      title: string;
      updatedAt: string;
    }>;
  };
  habits: {
    total: number;
    doneToday: number;
    pendingToday: number;
    items: HabitItemStatus[];
  };
  money: {
    loanConfigured: boolean;
    loanPrincipalRupees: number | null;
    loanPaidRupees: number;
    loanRemainingRupees: number | null;
    loanPercentPaid: number | null;
    monthlyLoanTargetRupees: number | null;
    monthlyIncomeTargetRupees: number | null;
    monthlyLoggedIncomeRupees: number;
    monthlyExpensesRupees: number;
    monthlySavingsRupees: number | null;
    familyMonthlyTargetRupees: number | null;
  };
  schedules: {
    total: number;
    activeCount: number;
    items: Array<{
      id: string;
      name: string;
      kind: string;
      weekdays: string[];
      startTime: string;
      endTime: string | null;
    }>;
  };
  services: {
    liveCount: number;
    totalCount: number;
    degradedCount: number;
    items: Array<{
      id: string;
      name: string;
      state: string;
      detail: string;
    }>;
    errorsToday: number;
  };
  setup: {
    remainingCount: number;
    items: StateSummarySetupItem[];
  };
}

export interface StateQueryClient
  extends
    Partial<TaskPrismaClient>,
    Partial<HabitPrismaClient>,
    Partial<FinancePrismaClient>,
    Partial<ProfilePrismaClient> {
  resumeDocument?: {
    count(args?: unknown): Promise<number>;
  };
}

export interface GetStateSummaryOptions {
  prisma?: StateQueryClient;
  hotContext?: HotJarvisTurnContext | null;
  includeServiceHealth?: boolean;
  includeSetup?: boolean;
  now?: Date;
}

export interface StateQueryAnswer {
  reply: string;
  actionChips: ActionChip[];
  sectionsCovered: string[];
  summary: StateSummaryPayload;
}

const COMPLETED_STATUSES = new Set(["completed", "done"]);
const CLOSED_TASK_STATUSES = new Set([
  "completed",
  "done",
  "archived",
  "cancelled",
]);
const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * Formats an unambiguous human date header in IST (Asia/Kolkata).
 */
export function getIstDateLabel(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);
}

/**
 * Returns localized greeting based on current IST hour.
 */
export function getTimeOfDayGreeting(now: Date = new Date()): string {
  const hourStr = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hour12: false,
  }).format(now);
  const hour = Number.parseInt(hourStr, 10);
  if (Number.isNaN(hour)) return "Good day";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatDueDateIstYmd(date: Date | null | undefined): string | null {
  if (!date) return null;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function computeGoalPct(
  current: number | null,
  target: number | null,
): number | null {
  if (
    current === null ||
    target === null ||
    !Number.isFinite(current) ||
    !Number.isFinite(target) ||
    target <= 0
  ) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round((current / target) * 1000) / 10));
}

function emptyFinanceSummary(): FinanceSummaryData {
  return {
    loan: {
      isConfigured: false,
      totalPrincipalRupees: null,
      totalPaidRupees: 0,
      remainingBalanceRupees: null,
      totalPrincipalPaise: null,
      totalPaidPaise: 0,
      remainingBalancePaise: null,
      percentPaid: null,
      monthlyTargetRupees: null,
    },
    income: {
      currentTargetRupees: null,
      goalTargetRupees: null,
    },
    family: {
      monthlyTargetRupees: null,
    },
    relocation: {
      label: null,
    },
    monthly: {
      monthName: "",
      loggedIncomeRupees: 0,
      incomeRupees: null,
      loanPaymentsRupees: 0,
      familyExpensesRupees: 0,
      familyTargetRupees: null,
      otherExpensesRupees: 0,
      totalExpensesRupees: 0,
      savingsRupees: null,
    },
    recentEntries: [],
  };
}

/**
 * Loads the canonical live state summary across Goals, Tasks, Habits, Money, Schedules,
 * Service Health, and Setup blockers using a single coordinated read pass.
 */
export async function getStateSummary(
  options?: GetStateSummaryOptions,
): Promise<StateSummaryPayload> {
  const now = options?.now ?? new Date();
  const istDateKey = getIstDateKey(now);
  const dateLabel = getIstDateLabel(now);
  const greeting = getTimeOfDayGreeting(now);
  const salutation =
    resolveUserSalutation(options?.hotContext) ||
    PERSONAL_INFO.identity.firstName ||
    "Divyesh";

  const injectedClient = options?.prisma;
  const dbClient = injectedClient ? undefined : getPrisma();

  const tasksPromise: Promise<TaskRecord[]> = injectedClient
    ? injectedClient.jarvisTask
      ? listTasks({ take: 200 }, injectedClient as TaskPrismaClient).catch(
          () => [],
        )
      : Promise.resolve([])
    : listTasks({ take: 200 }).catch(() => []);

  const habitsPromise: Promise<HabitItemStatus[]> = injectedClient
    ? injectedClient.habitLog && injectedClient.habitDefinition
      ? getTodayHabitsOverview(injectedClient as HabitPrismaClient).catch(
          () => [],
        )
      : Promise.resolve([])
    : getTodayHabitsOverview().catch(() => []);

  const goalsPromise: Promise<StateSummaryGoalItem[]> = (async () => {
    try {
      if (!injectedClient) {
        const tree = await listGoalsTree();
        return tree.flatGoals.map((g) => ({
          id: g.id,
          title: stripInternalIds(g.title),
          kind: g.kind,
          horizon: g.horizon,
          status: g.status,
          current: g.current,
          target: g.target,
          unit: g.unit,
          progressPct: g.progressPct,
          targetDate: g.targetDate ? g.targetDate.toISOString() : null,
          areaTitle: g.area?.name ?? null,
        }));
      }
      if (injectedClient.lifeGoal) {
        const rows = await listLifeGoals(injectedClient as ProfilePrismaClient);
        return rows.map((g) => ({
          id: g.id,
          title: stripInternalIds(g.title),
          kind: g.kind,
          horizon: "short",
          status: "active",
          current: g.current,
          target: g.target,
          unit: g.unit,
          progressPct: computeGoalPct(g.current, g.target),
          targetDate: null,
          areaTitle: null,
        }));
      }
      return [];
    } catch {
      return [];
    }
  })();

  const financePromise: Promise<FinanceSummaryData> = injectedClient
    ? injectedClient.financeEntry
      ? getFinanceSummary(injectedClient as FinancePrismaClient).catch(() =>
          emptyFinanceSummary(),
        )
      : Promise.resolve(emptyFinanceSummary())
    : getFinanceSummary().catch(() => emptyFinanceSummary());

  const schedulesPromise = injectedClient
    ? injectedClient.scheduleWindow
      ? listScheduleWindows(false, injectedClient as ProfilePrismaClient).catch(
          () => [],
        )
      : Promise.resolve([])
    : listScheduleWindows().catch(() => []);

  const includeHealth = options?.includeServiceHealth ?? true;
  const includeSetup = options?.includeSetup ?? !injectedClient;

  const [
    allTasks,
    habitItems,
    rawGoalItems,
    finance,
    schedules,
    healthSnapshot,
    errorsSnapshot,
    aiKeys,
    telegramStatus,
    activeResumeCount,
    expiredSiteConnections,
  ] = await Promise.all([
    tasksPromise,
    habitsPromise,
    goalsPromise,
    financePromise,
    schedulesPromise,
    includeHealth && !injectedClient
      ? getServiceHealth().catch(() => null)
      : Promise.resolve(null),
    includeHealth && !injectedClient
      ? getApiUsageErrorsBreakdown({ range: "today" }).catch(() => null)
      : Promise.resolve(null),
    includeSetup ? getProviderKeyStatus().catch(() => []) : Promise.resolve([]),
    includeSetup
      ? getTelegramSettingsStatus().catch(() => null)
      : Promise.resolve(null),
    includeSetup && dbClient?.resumeDocument
      ? dbClient.resumeDocument
          .count({ where: { isActive: true } })
          .catch(() => 0)
      : Promise.resolve(1),
    includeSetup && dbClient?.siteConnection
      ? dbClient.siteConnection
          .findMany({
            where: { loginState: { in: ["expired", "blocked"] } },
            select: { site: true, loginState: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const goalItems: StateSummaryGoalItem[] = rawGoalItems.map((g) => {
    const derived = computeDerivedGoalProgress({
      kind: g.kind,
      status: g.status,
      target: g.target,
      current: g.current,
      loanTotalPaidRupees:
        g.kind === "loan_principal" ? finance.loan.totalPaidRupees : undefined,
      monthlyIncomeRupees: finance.monthly.loggedIncomeRupees,
    });
    if (g.kind === "loan_principal") {
      return {
        ...g,
        current: derived.effectiveCurrent,
        progressPct: derived.progressPct,
      };
    }
    return {
      ...g,
      current: derived.effectiveCurrent ?? g.current,
      progressPct: g.progressPct !== null ? g.progressPct : derived.progressPct,
    };
  });

  const openTaskRows = allTasks.filter(
    (t) => !CLOSED_TASK_STATUSES.has((t.status || "").toLowerCase()),
  );
  const completedTaskRows = allTasks.filter((t) =>
    COMPLETED_STATUSES.has((t.status || "").toLowerCase()),
  );

  openTaskRows.sort((a, b) => {
    const rankDiff =
      (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2);
    if (rankDiff !== 0) return rankDiff;
    const dueA = a.dueDate
      ? new Date(a.dueDate).getTime()
      : Number.MAX_SAFE_INTEGER;
    const dueB = b.dueDate
      ? new Date(b.dueDate).getTime()
      : Number.MAX_SAFE_INTEGER;
    if (dueA !== dueB) return dueA - dueB;
    return (
      new Date(b.updatedAt ?? b.createdAt).getTime() -
      new Date(a.updatedAt ?? a.createdAt).getTime()
    );
  });

  const mappedOpenTasks: StateSummaryTaskItem[] = openTaskRows.map((t) => {
    const dueYmd = formatDueDateIstYmd(t.dueDate);
    const isDueToday = dueYmd === istDateKey;
    const isOverdue = Boolean(dueYmd && dueYmd < istDateKey);
    return {
      id: t.id,
      title: stripInternalIds(t.title),
      status: t.status,
      priority: t.priority,
      projectTag: t.projectTag,
      dueDate: t.dueDate ? new Date(t.dueDate).toISOString() : null,
      dueLabel: formatTaskDueDateIst(t.dueDate),
      isDueToday,
      isOverdue,
    };
  });

  const dueTodayCount = mappedOpenTasks.filter((t) => t.isDueToday).length;
  const overdueCount = mappedOpenTasks.filter((t) => t.isOverdue).length;

  const doneToday = habitItems.filter((h) => h.completedToday).length;
  const pendingToday = Math.max(0, habitItems.length - doneToday);

  const activeGoals = goalItems.filter(
    (g) => g.status !== "archived" && g.status !== "paused",
  );

  const activeSchedules = schedules.filter((s) => s.isActive && !s.isPaused);

  const serviceItems = (healthSnapshot?.services ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    state: s.state,
    detail: s.detail,
  }));
  const liveCount = serviceItems.filter(
    (s) => s.state === "live" || s.state === "keyless",
  ).length;
  const degradedCount = Math.max(0, serviceItems.length - liveCount);

  const setupItems: StateSummarySetupItem[] = [];
  if (includeSetup) {
    const configuredAiProviders = new Set<string>(
      aiKeys.filter((k) => k.source !== "missing").map((k) => k.provider),
    );
    const missingCoreAi = ["gemini", "groq"].filter(
      (p) => !configuredAiProviders.has(p),
    );
    if (missingCoreAi.length > 0) {
      setupItems.push({
        id: "setup_ai_keys",
        label: `Configure AI key${missingCoreAi.length > 1 ? "s" : ""} (${missingCoreAi.join(", ")})`,
        detail:
          "Required for reliable specialist routing and fallback coverage.",
        href: "/admin/settings",
        actionLabel: "Configure",
      });
    }

    const telegramConfigured =
      telegramStatus &&
      telegramStatus.botToken.source !== "missing" &&
      telegramStatus.chatId.source !== "missing";
    if (!telegramConfigured) {
      setupItems.push({
        id: "setup_telegram",
        label: "Connect Telegram bot for mobile approvals",
        detail:
          "Receive morning briefings and approve proposals from your phone.",
        href: "/admin/settings",
        actionLabel: "Connect",
      });
    }

    if (habitItems.length === 0) {
      setupItems.push({
        id: "setup_habit",
        label: "Add your first daily habit",
        detail:
          "Track daily streaks on Today and via quick voice/chat check-ins.",
        href: "/admin/chat?prompt=Create%20a%20daily%20habit%20for%20",
        actionLabel: "Add habit",
      });
    }

    if (activeResumeCount === 0) {
      setupItems.push({
        id: "setup_resume",
        label: "Upload active resume PDF",
        detail: "Powers public /api/resume downloads and portfolio diff sync.",
        href: "/admin/resume",
        actionLabel: "Upload",
      });
    }

    if (
      Array.isArray(expiredSiteConnections) &&
      expiredSiteConnections.length > 0
    ) {
      const expiredList = expiredSiteConnections
        .map((c: { site: string }) => c.site)
        .join(", ");
      setupItems.push({
        id: "setup_browser_logins",
        label: `Reconnect expired portal logins (${expiredList})`,
        detail:
          "Portal 24h Session Vault expired or was blocked; renew before applying.",
        href: "/admin/settings/browser-logins",
        actionLabel: "Reconnect",
      });
    }
  }

  return {
    dateLabel,
    istDateKey,
    greeting,
    salutation,
    goals: {
      total: goalItems.length,
      activeCount: activeGoals.length,
      items: goalItems,
    },
    tasks: {
      openCount: mappedOpenTasks.length,
      completedCount: completedTaskRows.length,
      dueTodayCount,
      overdueCount,
      open: mappedOpenTasks,
      recentlyCompleted: completedTaskRows.slice(0, 5).map((t) => ({
        id: t.id,
        title: stripInternalIds(t.title),
        updatedAt: new Date(t.updatedAt ?? t.createdAt).toISOString(),
      })),
    },
    habits: {
      total: habitItems.length,
      doneToday,
      pendingToday,
      items: habitItems,
    },
    money: {
      loanConfigured: finance.loan.isConfigured,
      loanPrincipalRupees: finance.loan.totalPrincipalRupees,
      loanPaidRupees: finance.loan.totalPaidRupees,
      loanRemainingRupees: finance.loan.remainingBalanceRupees,
      loanPercentPaid: finance.loan.percentPaid,
      monthlyLoanTargetRupees: finance.loan.monthlyTargetRupees,
      monthlyIncomeTargetRupees: finance.income.currentTargetRupees,
      monthlyLoggedIncomeRupees: finance.monthly.loggedIncomeRupees,
      monthlyExpensesRupees: finance.monthly.totalExpensesRupees,
      monthlySavingsRupees: finance.monthly.savingsRupees,
      familyMonthlyTargetRupees: finance.family.monthlyTargetRupees,
    },
    schedules: {
      total: schedules.length,
      activeCount: activeSchedules.length,
      items: activeSchedules.map((s) => ({
        id: s.id,
        name: stripInternalIds(s.name),
        kind: s.kind,
        weekdays: s.weekdays,
        startTime: s.startTime,
        endTime: s.endTime,
      })),
    },
    services: {
      liveCount,
      totalCount: serviceItems.length,
      degradedCount,
      items: serviceItems,
      errorsToday: errorsSnapshot?.totalErrors ?? 0,
    },
    setup: {
      remainingCount: setupItems.length,
      items: setupItems,
    },
  };
}

const TASKS_QUERY_RE =
  /\b(tasks?|todos?|to[\s_-]?do|backlog|action\s+items?|due\s+today|overdue)\b/i;
const HABITS_QUERY_RE = /\b(habb?its?|streaks?|gym|workout|check[\s-]?ins?)\b/i;
const GOALS_QUERY_RE = /\b(goals?|targets?|milestones?|okrs?)\b/i;
const MONEY_QUERY_RE =
  /\b(money|finance|financial|loan|debt|emi|expenses?|spending|income|cashflow|savings?)\b/i;
const SCHEDULE_QUERY_RE = /\b(schedules?|windows?|routine|timetable)\b/i;
const SERVICES_QUERY_RE =
  /\b(health|services?|apis?|system\s+status|uptime|errors?|setup|failing|integrations?)\b/i;
const BROAD_OVERVIEW_RE =
  /\b(what\s+(?:and\s+)?all\s+(?:we\s+)?have|complete\s+details|full\s+details|with\s+the\s+(?:task|goal|habit)\s+name|everything\s+(?:we|i)\s+have|overview|full\s+status|summary|brief\s*(?:me)?|snapshot|how\s+many\s+(?:items|things)\s+do\s+i\s+have)\b/i;

function formatGoalProgressText(goal: StateSummaryGoalItem): string {
  const isRupee =
    goal.unit === "INR" ||
    goal.unit === "₹" ||
    goal.kind === "loan_principal" ||
    goal.kind === "monthly_loan_target" ||
    goal.kind === "income" ||
    goal.kind === "family_support";
  const fmt = (val: number) =>
    isRupee ? formatINR(val) : `${val}${goal.unit ? ` ${goal.unit}` : ""}`;

  if (goal.target !== null && goal.current !== null) {
    const pct = goal.progressPct !== null ? ` (${goal.progressPct}%)` : "";
    return `${fmt(goal.current)} / ${fmt(goal.target)}${pct}`;
  }
  if (goal.target !== null) {
    return `target ${fmt(goal.target)}`;
  }
  if (goal.current !== null) {
    return `current ${fmt(goal.current)}`;
  }
  return goal.status;
}

/**
 * Deterministically answers a read-only state query directly from canonical database counts
 * without invoking any LLM or multi-agent fan-out.
 */
export async function answerStateQuery(
  query: string,
  options?: GetStateSummaryOptions & {
    channel?: "web" | "voice" | "telegram";
    recentSummary?: string;
  },
): Promise<StateQueryAnswer> {
  const cleanQuery = query.trim();
  const combinedHint = `${options?.recentSummary ?? ""}\n${cleanQuery}`.trim();
  const channel = options?.channel ?? "web";

  const wantsTasks = TASKS_QUERY_RE.test(cleanQuery);
  const wantsHabits = HABITS_QUERY_RE.test(cleanQuery);
  const wantsGoals = GOALS_QUERY_RE.test(cleanQuery);
  const wantsMoney = MONEY_QUERY_RE.test(cleanQuery);
  const wantsSchedule = SCHEDULE_QUERY_RE.test(cleanQuery);
  const wantsServices = SERVICES_QUERY_RE.test(cleanQuery);
  const wantsBroad =
    BROAD_OVERVIEW_RE.test(cleanQuery) ||
    (!wantsTasks &&
      !wantsHabits &&
      !wantsGoals &&
      !wantsMoney &&
      !wantsSchedule &&
      !wantsServices);

  // Follow-up like "with complete details, with the task name, what and all we have":
  // force inclusion of tasks when "task name" appears even if paired with "what and all we have".
  const includeTasks =
    wantsTasks || wantsBroad || /\btask\s+names?\b/i.test(cleanQuery);
  const includeHabits = wantsHabits || wantsBroad;
  const includeGoals = wantsGoals || wantsBroad;
  const includeMoney = wantsMoney || wantsBroad;
  const includeSchedule =
    wantsSchedule || (wantsBroad && !/\bonly\s+tasks?\b/i.test(cleanQuery));
  const includeServices = wantsServices;

  const summary = await getStateSummary({
    ...options,
    includeServiceHealth: wantsServices,
    includeSetup: wantsServices || wantsBroad,
  });

  const sectionsCovered: string[] = [];
  const lines: string[] = [];
  const chipGroups: ActionChip[][] = [];

  if (includeTasks) {
    sectionsCovered.push("tasks");
    const open = summary.tasks.open;
    const completedCount = summary.tasks.completedCount;
    if (channel === "voice") {
      if (open.length === 0) {
        lines.push(`You have 0 open tasks (${completedCount} completed).`);
      } else {
        const names = open
          .slice(0, 8)
          .map((t) => `${t.title}${t.dueLabel ? ` due ${t.dueLabel}` : ""}`)
          .join(", ");
        lines.push(
          `You have ${open.length} open task${open.length === 1 ? "" : "s"} (${completedCount} completed): ${names}.`,
        );
      }
    } else {
      lines.push(
        `**Tasks (${summary.tasks.openCount} open · ${completedCount} completed)**`,
      );
      if (open.length === 0) {
        lines.push("- No open tasks.");
      } else {
        for (const t of open.slice(0, 25)) {
          const duePart = t.dueLabel ? ` · due ${t.dueLabel}` : "";
          const tagPart =
            t.projectTag && t.projectTag !== "personal"
              ? ` · ${t.projectTag}`
              : "";
          lines.push(
            `- [${t.priority.toUpperCase()}] **${t.title}** (${t.status}${tagPart}${duePart})`,
          );
        }
        if (open.length > 25) {
          lines.push(`- _…and ${open.length - 25} more open tasks._`);
        }
      }
    }
    for (const t of open.slice(0, 4)) {
      chipGroups.push(
        buildTaskActionChips(
          { id: t.id, title: t.title, status: t.status },
          open.length === 1 ? "pair" : "open",
        ),
      );
    }
  }

  if (includeHabits) {
    sectionsCovered.push("habits");
    const { items, doneToday, total } = summary.habits;
    if (channel === "voice") {
      if (items.length === 0) {
        lines.push("You have 0 daily habits configured.");
      } else {
        const desc = items
          .map(
            (h) =>
              `${h.name} (${h.completedToday ? "done today" : "pending"}, ${h.streak} day streak)`,
          )
          .join(", ");
        lines.push(
          `Habits today: ${doneToday} of ${total} complete — ${desc}.`,
        );
      }
    } else {
      lines.push(
        `${lines.length > 0 ? "\n" : ""}**Habits (${doneToday}/${total} done today)**`,
      );
      if (items.length === 0) {
        lines.push("- No habits configured yet.");
      } else {
        for (const h of items) {
          const stateLabel = h.completedToday ? "Done today" : "Pending today";
          lines.push(
            `- **${h.name}** — ${stateLabel} · ${h.streak}d streak (target ${h.targetDays}/wk)`,
          );
        }
      }
    }
    for (const h of items.slice(0, 4)) {
      chipGroups.push(
        buildHabitActionChips(
          {
            name: h.name,
            date: summary.istDateKey,
            completedToday: h.completedToday,
          },
          "pair",
        ),
      );
    }
  }

  if (includeGoals) {
    sectionsCovered.push("goals");
    const items = summary.goals.items;
    if (channel === "voice") {
      if (items.length === 0) {
        lines.push("You have 0 goals saved.");
      } else {
        const desc = items
          .slice(0, 6)
          .map((g) => `${g.title}: ${formatGoalProgressText(g)}`)
          .join("; ");
        lines.push(`You have ${items.length} goals: ${desc}.`);
      }
    } else {
      lines.push(
        `${lines.length > 0 ? "\n" : ""}**Goals (${items.length} total)**`,
      );
      if (items.length === 0) {
        lines.push("- No goals configured yet.");
      } else {
        for (const g of items.slice(0, 15)) {
          const area = g.areaTitle ? ` · ${g.areaTitle}` : "";
          lines.push(`- **${g.title}** — ${formatGoalProgressText(g)}${area}`);
        }
      }
    }
  }

  if (includeMoney) {
    sectionsCovered.push("money");
    const m = summary.money;
    if (channel === "voice") {
      const loanText = m.loanConfigured
        ? `Loan remaining is ${formatINR(m.loanRemainingRupees ?? 0)} out of ${formatINR(m.loanPrincipalRupees ?? 0)}.`
        : "Loan principal is not configured.";
      const spendText = `This month expenses are ${formatINR(m.monthlyExpensesRupees)}.`;
      lines.push(`${loanText} ${spendText}`);
    } else {
      lines.push(`${lines.length > 0 ? "\n" : ""}**Money**`);
      if (m.loanConfigured) {
        lines.push(
          `- Loan: ${formatINR(m.loanRemainingRupees ?? 0)} remaining of ${formatINR(m.loanPrincipalRupees ?? 0)} (${m.loanPercentPaid ?? 0}% paid)`,
        );
      } else {
        lines.push("- Loan principal: Not set");
      }
      lines.push(
        `- Monthly spend: ${formatINR(m.monthlyExpensesRupees)} · Logged income: ${formatINR(m.monthlyLoggedIncomeRupees)}${m.monthlyIncomeTargetRupees !== null ? ` (target ${formatINR(m.monthlyIncomeTargetRupees)})` : ""}`,
      );
    }
  }

  if (includeSchedule && summary.schedules.items.length > 0) {
    sectionsCovered.push("schedules");
    if (channel === "voice") {
      const desc = summary.schedules.items
        .slice(0, 5)
        .map((s) => `${s.name} at ${s.startTime}`)
        .join(", ");
      lines.push(`Active schedule windows: ${desc}.`);
    } else {
      lines.push(
        `${lines.length > 0 ? "\n" : ""}**Schedule Windows (${summary.schedules.activeCount})**`,
      );
      for (const s of summary.schedules.items.slice(0, 10)) {
        const range = s.endTime ? `${s.startTime}–${s.endTime}` : s.startTime;
        lines.push(`- **${s.name}** (${s.weekdays.join(", ")}) · ${range}`);
      }
    }
  }

  if (includeServices) {
    sectionsCovered.push("services");
    const svc = summary.services;
    if (channel === "voice") {
      lines.push(
        `Services: ${svc.liveCount} of ${svc.totalCount} connected cleanly, with ${svc.errorsToday} logged API errors today.`,
      );
    } else {
      lines.push(
        `${lines.length > 0 ? "\n" : ""}**System Health (${svc.liveCount}/${svc.totalCount} live · ${svc.errorsToday} errors today)**`,
      );
      for (const item of svc.items) {
        lines.push(`- ${item.name}: **${item.state}** (${item.detail})`);
      }
      if (summary.setup.items.length > 0) {
        lines.push("", "**Remaining Setup**");
        for (const step of summary.setup.items) {
          lines.push(`- ${step.label}`);
        }
      }
    }
  }

  // Fallback context mention if prior context narrowed an entity without explicit keyword
  if (lines.length === 0 && combinedHint) {
    lines.push(
      `Tasks: ${summary.tasks.openCount} open · Habits: ${summary.habits.doneToday}/${summary.habits.total} today · Goals: ${summary.goals.total}.`,
    );
  }

  const rawText = stripInternalIds(lines.join("\n"));
  const formatted = formatOutboundMessage(
    rawText,
    channel === "telegram" ? "telegram" : channel === "voice" ? "voice" : "web",
  );

  return {
    reply: formatted,
    actionChips: mergeActionChips(chipGroups, 6),
    sectionsCovered,
    summary,
  };
}
