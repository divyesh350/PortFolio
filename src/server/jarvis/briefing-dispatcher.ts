/**
 * @file briefing-dispatcher.ts
 * @description Schedules and dispatches the 4 Asia/Kolkata (IST) JARVIS briefings
 *              and processes due reminder alerts via Telegram and database records.
 *              Reads only stored LifeGoal, HabitDefinition, and ScheduleWindow tables;
 *              never uses hardcoded personal targets, habits, or clock times;
 *              gates cron tasks, reminders, goal updates, and gym check-ins behind proposals.
 *
 * @responsibilities
 * - Calculate current Asia/Kolkata date, weekday, and minute boundaries.
 * - Enforce idempotency via unique (kind, dispatchDate) compound index in BriefingDispatch.
 * - Morning (7:30 AM): list stored tasks & habits, ask for missing facts, propose <=3 fast-tier actions.
 * - Gym: quiet unless a gym ScheduleWindow AND matching HabitDefinition exist; asks Yes / Not yet via proposal.
 * - Study: quiet unless a study ScheduleWindow exists; uses stored clock times.
 * - Weekly Review (Sunday 6:00 PM): reports stored numbers (Unset if missing); focus lines become create_task proposals.
 * - Query and advance / complete due Reminder records only after Telegram accepts.
 *
 * @dependencies
 * - zod: Validation of LLM-proposed actions
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/categories.ts: PROJECT_TAGS
 * - src/server/jarvis/money.ts: formatINR
 * - src/server/jarvis/finance-repository.ts: Debt & cashflow metrics
 * - src/server/jarvis/habit-repository.ts: Today habits, streaks, weekly completions
 * - src/server/jarvis/job-repository.ts: Job application metrics
 * - src/server/jarvis/profile-repository.ts: ScheduleWindow, LifeGoal, HabitDefinition readers
 * - src/server/jarvis/proposal-repository.ts: Proposal queueing
 * - src/server/jarvis/llm-router.ts: Fast & reasoning completions
 * - src/server/jarvis/reminder-repository.ts: Due reminders & advancement
 * - src/server/jarvis/task-repository.ts: Pending tasks
 * - src/server/jarvis/telegram-service.ts: Outbound messages & buttons
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { PROJECT_TAGS, type ProjectTag } from "./categories";
import {
  type FinanceSummaryData,
  getFinanceSummary,
} from "./finance-repository";
import {
  getTodayHabitsOverview,
  getWeekHabitCompletions,
  type HabitItemStatus,
  isHabitCompletedOnDate,
} from "./habit-repository";
import { getJobFunnelMetrics, type JobFunnelMetrics } from "./job-repository";
import { executeLlmCompletion } from "./llm-router";
import { formatINR } from "./money";
import {
  isScheduleWindowActiveAt,
  isTodayInScheduleWindow,
  type LifeGoalRecord,
  listHabitDefinitions,
  listLifeGoals,
  listScheduleWindows,
  type ScheduleWindowRecord,
} from "./profile-repository";
import {
  createProposal,
  type JarvisProposalRecord,
  type ProposalPrismaClient,
} from "./proposal-repository";
import {
  type ProviderSecretStore,
  resolveTelegramSecret,
} from "./provider-secret-service";
import {
  advanceOrCompleteReminder,
  getDueReminders,
} from "./reminder-repository";
import { listTasks, type TaskRecord } from "./task-repository";
import {
  sendTelegramMessage,
  type TelegramReplyMarkup,
} from "./telegram-service";
import { buildProposalReplyMarkup } from "./telegram-webhook";

export type BriefingKind = "morning" | "gym" | "study" | "weekly_review";

export interface KolkataTimeInfo {
  year: string;
  month: string;
  day: string;
  weekday: string;
  hour: number;
  minute: number;
  totalMinutes: number;
  kolkataDateStr: string;
  dispatchDate: Date;
}

const morningTaskPayloadSchema = z.object({
  title: z.string().trim().min(2),
  description: z.string().trim().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  projectTag: z.enum(PROJECT_TAGS).optional(),
});

const morningReminderPayloadSchema = z.object({
  message: z.string().trim().min(2),
  triggerAt: z.string().trim().min(4),
  recurrence: z.enum(["once", "daily", "weekly"]).optional(),
});

const morningGoalPayloadSchema = z.object({
  targetType: z.enum(["goal", "habit", "schedule"]).default("goal"),
  kind: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  target: z.number().finite().nonnegative().optional(),
  current: z.number().finite().nonnegative().optional(),
  unit: z.string().trim().optional(),
  note: z.string().trim().optional(),
});

const morningProposalItemSchema = z.object({
  kind: z.enum(["create_task", "create_reminder", "update_goal"]),
  summary: z.string().trim().min(3),
  payload: z.record(z.string(), z.unknown()),
});

const morningProposalsResponseSchema = z.object({
  proposals: z.array(z.unknown()).max(10),
});

const weeklyFocusResponseSchema = z.object({
  focusTasks: z
    .array(
      z.object({
        title: z.string().trim().min(3),
        priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
        projectTag: z.enum(PROJECT_TAGS).optional(),
      }),
    )
    .max(5),
});

/**
 * Returns current date, weekday, and minute in Asia/Kolkata timezone.
 */
export function getKolkataTimeInfo(now = new Date()): KolkataTimeInfo {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  const day = parts.find((p) => p.type === "day")!.value;
  const weekday = parts.find((p) => p.type === "weekday")!.value;
  const rawHour = parseInt(parts.find((p) => p.type === "hour")!.value, 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = parseInt(parts.find((p) => p.type === "minute")!.value, 10);

  const kolkataDateStr = `${year}-${month}-${day}`;
  const dispatchDate = new Date(`${kolkataDateStr}T00:00:00.000Z`);
  const totalMinutes = hour * 60 + minute;

  return {
    year,
    month,
    day,
    weekday,
    hour,
    minute,
    totalMinutes,
    kolkataDateStr,
    dispatchDate,
  };
}

export interface MorningProposedAction {
  kind: "create_task" | "create_reminder" | "update_goal";
  summary: string;
  payload: Record<string, unknown>;
}

export interface MorningBriefingBuildResult {
  text: string;
  proposedItems: MorningProposedAction[];
}

export interface MorningBriefingBuildOptions {
  now?: Date;
  prisma?: BriefingPrismaClient;
  tasks?: TaskRecord[];
  habits?: HabitItemStatus[];
  goals?: LifeGoalRecord[];
  scheduleWindows?: ScheduleWindowRecord[];
  finance?: FinanceSummaryData;
  completionFn?: typeof executeLlmCompletion;
}

/**
 * Generates Morning Briefing (7:30 AM Daily) strictly from stored data,
 * asking for missing facts without pretending numbers, and requesting up to
 * 3 non-monetary action proposals from the fast tier (gracefully returning 0 if the model fails).
 */
export async function buildMorningBriefing(
  options?: MorningBriefingBuildOptions,
): Promise<MorningBriefingBuildResult> {
  const now = options?.now ?? new Date();
  const completionFn = options?.completionFn ?? executeLlmCompletion;
  const prisma = options?.prisma;

  const [tasks, habits, goals, scheduleWindows, finance] = await Promise.all([
    options?.tasks
      ? Promise.resolve(options.tasks)
      : prisma && !("jarvisTask" in prisma)
        ? Promise.resolve([] as TaskRecord[])
        : listTasks({ status: "pending" }, prisma as never),
    options?.habits
      ? Promise.resolve(options.habits)
      : prisma && !("habitLog" in prisma)
        ? Promise.resolve([] as HabitItemStatus[])
        : getTodayHabitsOverview(prisma as never),
    options?.goals
      ? Promise.resolve(options.goals)
      : prisma && !("lifeGoal" in prisma)
        ? Promise.resolve([] as LifeGoalRecord[])
        : listLifeGoals(prisma),
    options?.scheduleWindows
      ? Promise.resolve(options.scheduleWindows)
      : listScheduleWindows(false, prisma),
    options?.finance
      ? Promise.resolve(options.finance)
      : prisma && !("financeEntry" in prisma)
        ? Promise.resolve({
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
            income: { currentTargetRupees: null, goalTargetRupees: null },
            family: { monthlyTargetRupees: null },
            relocation: { label: null },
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
          } satisfies FinanceSummaryData)
        : getFinanceSummary(prisma as never),
  ]);

  const priorityOrder: Record<string, number> = {
    urgent: 4,
    high: 3,
    medium: 2,
    low: 1,
  };
  const topTasks = [...tasks]
    .sort(
      (a, b) =>
        (priorityOrder[b.priority] || 1) - (priorityOrder[a.priority] || 1),
    )
    .slice(0, 3);

  let text = `🌅 *JARVIS Morning Briefing*\n\n`;

  // Top Tasks
  text += `🎯 *Top Open Tasks:*\n`;
  if (topTasks.length === 0) {
    text += `• No pending tasks.\n`;
  } else {
    for (const t of topTasks) {
      text += `• [${t.projectTag.toUpperCase()}] ${t.title} (${t.priority})\n`;
    }
  }

  // User-defined Habits
  text += `\n⚡ *Today's Habits:*\n`;
  if (habits.length === 0) {
    text += `• Unset — which daily habits do you want me to track?\n`;
  } else {
    for (const h of habits) {
      const status = h.completedToday ? "✅" : "⏳";
      const streakStr = h.streak > 0 ? ` (🔥 ${h.streak}d streak)` : "";
      text += `${status} ${h.name}${streakStr}\n`;
    }
  }

  // Stored Schedule Windows active today
  const todaysWindows = scheduleWindows.filter((w) =>
    isTodayInScheduleWindow(w, now),
  );
  text += `\n🗓️ *Schedule Today:*\n`;
  if (scheduleWindows.length === 0) {
    text += `• Unset — share your workout or study days and times when ready.\n`;
  } else if (todaysWindows.length === 0) {
    text += `• No scheduled blocks for today.\n`;
  } else {
    for (const w of todaysWindows) {
      text += `• ${w.name}: ${w.startTime}${w.endTime ? ` – ${w.endTime}` : ""} IST\n`;
    }
  }

  // Missing personal facts check (never pretend a number)
  const missingFacts: string[] = [];
  if (!finance.loan.isConfigured) missingFacts.push("loan target");
  if (finance.income.goalTargetRupees === null)
    missingFacts.push("income target");
  if (missingFacts.length > 0) {
    text += `\n❓ *Unset Profile Facts:* ${missingFacts.join(", ")} — reply with your numbers anytime so I can track them.\n`;
  }

  // Generate up to 3 proposals on fast tier using ONLY stored goals/tasks/habits
  const proposedItems: MorningProposedAction[] = [];
  const monthlyLoanTarget = finance.loan.monthlyTargetRupees;
  const behindMonthlyLoanTarget =
    monthlyLoanTarget !== null &&
    monthlyLoanTarget > 0 &&
    finance.monthly.loanPaymentsRupees < monthlyLoanTarget;

  try {
    const prompt = `You are JARVIS generating up to 3 morning action proposals from the user's stored profile ONLY.
NEVER invent rupee amounts, loan balances, habit names, or clock times that are not in the data below.
NEVER propose log_loan_payment or log_expense.
${
  behindMonthlyLoanTarget
    ? `Note: Stored monthly loan target is ${formatINR(monthlyLoanTarget!)} and this month paid so far is ${formatINR(finance.monthly.loanPaymentsRupees)}. You may propose a create_reminder (NOT a payment) to review this month's loan payment.`
    : ""
}

Stored Open Tasks:
${topTasks.length > 0 ? topTasks.map((t) => `- ${t.title} [${t.projectTag}, ${t.priority}]`).join("\n") : "- None"}

Stored Habits:
${habits.length > 0 ? habits.map((h) => `- ${h.name} (completedToday=${h.completedToday}, streak=${h.streak})`).join("\n") : "- None"}

Stored Goals:
${goals.length > 0 ? goals.map((g) => `- ${g.kind}: ${g.title} target=${g.target ?? "unset"} current=${g.current ?? "unset"} ${g.unit ?? ""}`).join("\n") : "- None"}

Stored Schedule Windows Today:
${todaysWindows.length > 0 ? todaysWindows.map((w) => `- ${w.name} (${w.startTime}${w.endTime ? `-${w.endTime}` : ""})`).join("\n") : "- None"}

Current IST Date: ${getKolkataTimeInfo(now).kolkataDateStr}

Output strict JSON with up to 3 concise proposals:
{
  "proposals": [
    {
      "kind": "create_task" | "create_reminder" | "update_goal",
      "summary": "Short plain sentence e.g. 'Add task: ...' or 'Remind: ...'",
      "payload": { ... }
    }
  ]
}
For create_task payload: { "title": "...", "priority": "low"|"medium"|"high"|"urgent", "projectTag": "career"|"mezudion"|"fresh-pallet"|"personal" }.
For create_reminder payload: { "message": "...", "triggerAt": "ISO-8601 IST string", "recurrence": "once" }.
For update_goal payload: { "targetType": "goal", "kind": "...", "title": "...", "target": number }.`;

    const completion = await completionFn({
      tier: "fast",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      responseFormat: { type: "json_object" },
    });

    if (completion.content) {
      const rawJson = JSON.parse(completion.content);
      const parsed = morningProposalsResponseSchema.safeParse(rawJson);
      if (parsed.success) {
        for (const rawItem of parsed.data.proposals) {
          if (proposedItems.length >= 3) break;
          const itemResult = morningProposalItemSchema.safeParse(rawItem);
          if (!itemResult.success) continue;
          const item = itemResult.data;
          if (item.kind === "create_task") {
            const p = morningTaskPayloadSchema.safeParse(item.payload);
            if (p.success) {
              proposedItems.push({
                kind: "create_task",
                summary: item.summary.startsWith("Add task:")
                  ? item.summary
                  : `Add task: ${p.data.title}`,
                payload: p.data,
              });
            }
          } else if (item.kind === "create_reminder") {
            const p = morningReminderPayloadSchema.safeParse(item.payload);
            if (
              p.success &&
              !Number.isNaN(new Date(p.data.triggerAt).getTime())
            ) {
              proposedItems.push({
                kind: "create_reminder",
                summary: item.summary,
                payload: p.data,
              });
            }
          } else if (item.kind === "update_goal") {
            const p = morningGoalPayloadSchema.safeParse(item.payload);
            if (p.success && p.data.kind && p.data.title) {
              proposedItems.push({
                kind: "update_goal",
                summary: item.summary,
                payload: p.data,
              });
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn("[MorningBriefing] Fast-tier proposals skipped:", err);
  }

  return {
    text: text.trim(),
    proposedItems: proposedItems.slice(0, 3),
  };
}

/**
 * Convenience wrapper returning only the formatted morning briefing text.
 */
export async function buildMorningBriefingText(
  options?: MorningBriefingBuildOptions,
): Promise<string> {
  const { text } = await buildMorningBriefing(options);
  return text;
}

/**
 * Generates Gym Check-In question text strictly from stored ScheduleWindow and HabitDefinition.
 */
export function buildGymCheckInText(
  window: Pick<ScheduleWindowRecord, "name" | "startTime">,
  habitName: string,
): string {
  return `🏋️ *JARVIS ${window.name} Check-In*\n\nIt is ${window.startTime} IST. Did you complete *${habitName}* today?`;
}

/**
 * Generates Study Kickoff text strictly from stored ScheduleWindow clock times.
 */
export function buildStudyKickoffText(
  window: Pick<ScheduleWindowRecord, "name" | "startTime" | "endTime">,
): string {
  const timeRange = window.endTime
    ? `${window.startTime} – ${window.endTime} IST`
    : `${window.startTime} IST`;
  return `📚 *JARVIS ${window.name} Kickoff*\n\nIt is ${window.startTime} IST. Your scheduled ${timeRange} focus block starts now.`;
}

export interface WeeklyReviewFocusTask {
  title: string;
  priority: "low" | "medium" | "high" | "urgent";
  projectTag: ProjectTag;
}

export interface WeeklyReviewBuildResult {
  text: string;
  focusTasks: WeeklyReviewFocusTask[];
}

export interface WeeklyReviewBuildOptions {
  now?: Date;
  prisma?: BriefingPrismaClient;
  finance?: FinanceSummaryData;
  funnel?: { metrics: JobFunnelMetrics };
  habits?: Array<{ name: string; targetDays: number }>;
  weekHabits?: Record<string, number>;
  completionFn?: typeof executeLlmCompletion;
}

/**
 * Generates Sunday Weekly Review from stored numbers only.
 * Unconfigured loans or habits are explicitly reported as Unset.
 * Focus lines from the reasoning tier become create_task proposals.
 */
export async function buildWeeklyReview(
  options?: WeeklyReviewBuildOptions,
): Promise<WeeklyReviewBuildResult> {
  const now = options?.now ?? new Date();
  const completionFn = options?.completionFn ?? executeLlmCompletion;
  const prisma = options?.prisma;

  const [finance, funnel, habitDefs, weekHabits] = await Promise.all([
    options?.finance
      ? Promise.resolve(options.finance)
      : prisma && !("financeEntry" in prisma)
        ? Promise.resolve({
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
            income: { currentTargetRupees: null, goalTargetRupees: null },
            family: { monthlyTargetRupees: null },
            relocation: { label: null },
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
          } satisfies FinanceSummaryData)
        : getFinanceSummary(prisma as never),
    options?.funnel
      ? Promise.resolve(options.funnel)
      : prisma && !("jobApplication" in prisma)
        ? Promise.resolve({
            metrics: {
              total: 0,
              saved: 0,
              applied: 0,
              interview: 0,
              offer: 0,
              rejected: 0,
            },
          })
        : getJobFunnelMetrics(),
    options?.habits
      ? Promise.resolve(options.habits)
      : listHabitDefinitions(false, prisma),
    options?.weekHabits
      ? Promise.resolve(options.weekHabits)
      : prisma && !("habitLog" in prisma)
        ? Promise.resolve({} as Record<string, number>)
        : getWeekHabitCompletions(now, prisma as never),
  ]);

  let focusTasks: WeeklyReviewFocusTask[] = [];
  let focusSummaryText = "";

  try {
    const habitLines =
      habitDefs.length > 0
        ? habitDefs
            .map(
              (h) =>
                `- ${h.name}: ${weekHabits[h.name] ?? 0}/${h.targetDays} days completed`,
            )
            .join("\n")
        : "- Unset (no habits configured)";

    const loanContext = finance.loan.isConfigured
      ? `Debt Paid: ${formatINR(finance.loan.totalPaidRupees)} / ${formatINR(finance.loan.totalPrincipalRupees ?? 0)} (${finance.loan.percentPaid ?? 0}%), Remaining: ${formatINR(finance.loan.remainingBalanceRupees ?? 0)}`
      : "Loan: Unset";

    const prompt = `You are JARVIS analyzing weekly progress using ONLY the stored figures below.
Financial Status:
- ${loanContext}
- Monthly Savings: ${finance.monthly.savingsRupees !== null ? formatINR(finance.monthly.savingsRupees) : "Unset"}

Job Search Funnel:
- Total: ${funnel.metrics.total}, Applied: ${funnel.metrics.applied}, Interview: ${funnel.metrics.interview}, Offer: ${funnel.metrics.offer}

Weekly Habit Performance (Mon–Sun):
${habitLines}

Propose up to 3 realistic, high-impact next-week tasks in strict JSON:
{
  "focusTasks": [
    {
      "title": "Actionable task under 15 words",
      "priority": "low" | "medium" | "high" | "urgent",
      "projectTag": "career" | "mezudion" | "fresh-pallet" | "personal"
    }
  ]
}`;

    const completion = await completionFn({
      messages: [{ role: "user", content: prompt }],
      tier: "reasoning",
      responseFormat: { type: "json_object" },
    });

    if (completion.content) {
      const parsedJson = JSON.parse(completion.content);
      const parsed = weeklyFocusResponseSchema.safeParse(parsedJson);
      if (parsed.success) {
        focusTasks = parsed.data.focusTasks.slice(0, 3).map((t) => ({
          title: t.title,
          priority: t.priority ?? "medium",
          projectTag: t.projectTag ?? "career",
        }));
      }
    }
  } catch (err) {
    console.warn("[WeeklyReview] Reasoning completion fallback:", err);
  }

  if (focusTasks.length > 0) {
    focusSummaryText = focusTasks.map((t) => `• ${t.title}`).join("\n");
  } else {
    focusSummaryText = "• No automated focus proposals generated this week.";
  }

  let text = `📊 *JARVIS Sunday Weekly Review*\n\n`;
  text += `💰 *Loan & Finance:*\n`;
  if (finance.loan.isConfigured && finance.loan.totalPrincipalRupees !== null) {
    text += `• Cleared: ${formatINR(finance.loan.totalPaidRupees)} / ${formatINR(finance.loan.totalPrincipalRupees)} (${finance.loan.percentPaid ?? 0}%)\n`;
    text += `• Remaining: ${formatINR(finance.loan.remainingBalanceRupees ?? 0)}\n`;
  } else {
    text += `• Loan target: Unset (paid logged: ${formatINR(finance.loan.totalPaidRupees)})\n`;
  }

  text += `\n💼 *Career Pipeline:*\n`;
  text += `• Total Applications: ${funnel.metrics.total}\n`;
  text += `• Applied: ${funnel.metrics.applied} | Interview: ${funnel.metrics.interview} | Offer: ${funnel.metrics.offer}\n`;

  text += `\n⚡ *Weekly Habit Performance (Mon–Sun):*\n`;
  if (habitDefs.length === 0) {
    text += `• Habits: Unset\n`;
  } else {
    for (const h of habitDefs) {
      text += `• ${h.name}: ${weekHabits[h.name] ?? 0}/${h.targetDays} days completed\n`;
    }
  }

  text += `\n🚀 *Proposed Next-Week Focus Tasks:*\n${focusSummaryText}\n`;

  return { text: text.trim(), focusTasks };
}

export async function buildWeeklyReviewText(
  now = new Date(),
  options?: Omit<WeeklyReviewBuildOptions, "now">,
): Promise<string> {
  const { text } = await buildWeeklyReview({ ...options, now });
  return text;
}

/**
 * Determines which briefings are due based on Asia/Kolkata wall-clock time
 * and stored ScheduleWindow definitions.
 * Gym and study stay completely quiet unless those ScheduleWindows exist.
 */
export function getDueBriefingKinds(
  timeInfo: KolkataTimeInfo,
  scheduleWindows: ScheduleWindowRecord[] = [],
): BriefingKind[] {
  const kinds: BriefingKind[] = [];
  const { weekday, totalMinutes } = timeInfo;

  // 1. Morning Briefing: 7:30 AM – 1:00 PM IST daily
  if (totalMinutes >= 450 && totalMinutes <= 780) {
    kinds.push("morning");
  }

  // 2. Gym Check-In: only if an active "gym" ScheduleWindow is configured
  const gymWindow = scheduleWindows.find((w) => w.kind === "gym" && w.isActive);
  if (
    gymWindow &&
    isScheduleWindowActiveAt(gymWindow, weekday, totalMinutes, 105)
  ) {
    kinds.push("gym");
  }

  // 3. Study Kickoff: only if an active "study" ScheduleWindow is configured
  const studyWindow = scheduleWindows.find(
    (w) => w.kind === "study" && w.isActive,
  );
  if (
    studyWindow &&
    isScheduleWindowActiveAt(studyWindow, weekday, totalMinutes, 120)
  ) {
    kinds.push("study");
  }

  // 4. Sunday Weekly Review: 6:00 PM – 11:59 PM IST Sunday
  if (weekday === "Sunday" && totalMinutes >= 1080) {
    kinds.push("weekly_review");
  }

  return kinds;
}

export interface DispatchResult {
  briefingsDispatched: string[];
  briefingsSkipped: string[];
  proposalsCreated: number;
  remindersProcessed: number;
}

export interface BriefingPrismaClient extends Partial<ProposalPrismaClient> {
  providerSecret?: ProviderSecretStore;
  briefingDispatch: {
    findUnique(args: {
      where: {
        kind_dispatchDate: {
          kind: BriefingKind;
          dispatchDate: Date;
        };
      };
    }): Promise<unknown>;
    create(args: {
      data: {
        kind: BriefingKind;
        dispatchDate: Date;
        payload: string;
      };
    }): Promise<unknown>;
  };
}

async function sendProposalPromptToTelegram(
  chatId: string,
  proposal: JarvisProposalRecord,
  options?: {
    prisma?: BriefingPrismaClient;
    fetchImpl?: typeof fetch;
    labels?: { approve?: string; skip?: string };
  },
): Promise<boolean> {
  try {
    const res = await sendTelegramMessage(
      chatId,
      `📝 *Proposal:* ${proposal.summary}`,
      options?.prisma,
      {
        replyMarkup: buildProposalReplyMarkup(proposal.id, options?.labels),
        fetchImpl: options?.fetchImpl,
      },
    );
    return res.ok === true;
  } catch (err) {
    console.warn(
      `[Cron Dispatcher] Failed sending proposal ${proposal.id}:`,
      err,
    );
    return false;
  }
}

/**
 * Master dispatcher triggered by Vercel Cron.
 * Evaluates due briefings, sends proposals with option buttons,
 * records sends idempotently in BriefingDispatch, and processes due reminders.
 */
export async function executeCronDispatcher(options?: {
  forcedKind?: BriefingKind;
  now?: Date;
  prisma?: BriefingPrismaClient;
  skipReminders?: boolean;
  scheduleWindows?: ScheduleWindowRecord[];
  completionFn?: typeof executeLlmCompletion;
  fetchImpl?: typeof fetch;
}): Promise<DispatchResult> {
  const now = options?.now || new Date();
  const timeInfo = getKolkataTimeInfo(now);
  const prisma =
    options?.prisma || (getPrisma() as unknown as BriefingPrismaClient);
  const myChatId = await resolveTelegramSecret(
    "telegram_chat",
    options?.prisma,
  );

  const proposalClient =
    options?.prisma && "jarvisProposal" in options.prisma
      ? (options.prisma as ProposalPrismaClient)
      : undefined;

  const scheduleWindows =
    options?.scheduleWindows ??
    (await listScheduleWindows(false, proposalClient ?? options?.prisma));

  const kindsToCheck: BriefingKind[] = options?.forcedKind
    ? [options.forcedKind]
    : getDueBriefingKinds(timeInfo, scheduleWindows);

  const briefingsDispatched: string[] = [];
  const briefingsSkipped: string[] = [];
  let proposalsCreated = 0;

  for (const kind of kindsToCheck) {
    const existing = await prisma.briefingDispatch.findUnique({
      where: {
        kind_dispatchDate: {
          kind,
          dispatchDate: timeInfo.dispatchDate,
        },
      },
    });

    if (existing) {
      briefingsSkipped.push(
        `${kind} (already sent on ${timeInfo.kolkataDateStr})`,
      );
      continue;
    }

    let text = "";
    let replyMarkup: TelegramReplyMarkup | undefined;
    let pendingMorningItems: MorningProposedAction[] = [];
    let pendingWeeklyTasks: WeeklyReviewFocusTask[] = [];

    if (kind === "morning") {
      const morning = await buildMorningBriefing({
        now,
        prisma: options?.prisma,
        scheduleWindows,
        completionFn: options?.completionFn,
      });
      text = morning.text;
      pendingMorningItems = morning.proposedItems;
    } else if (kind === "gym") {
      const gymWindow = scheduleWindows.find(
        (w) => w.kind === "gym" && w.isActive,
      );
      if (!gymWindow) {
        briefingsSkipped.push("gym (skipped: no schedule window configured)");
        continue;
      }

      const habits = await listHabitDefinitions(
        false,
        proposalClient ?? options?.prisma,
      );
      const gymHabit = habits.find(
        (h) =>
          /gym|workout|lift|exercise|train/i.test(h.name) ||
          h.name.toLowerCase() === gymWindow.name.toLowerCase(),
      );

      if (!gymHabit) {
        briefingsSkipped.push("gym (skipped: no matching habit defined)");
        continue;
      }

      const alreadyLogged = await isHabitCompletedOnDate(
        gymHabit.name,
        now,
        proposalClient,
      );
      if (alreadyLogged) {
        briefingsSkipped.push("gym (skipped: habit already logged today)");
        continue;
      }

      const { proposal, created } = await createProposal(
        {
          source: "gym",
          kind: "log_habit",
          summary: `Log habit: ${gymHabit.name} (${timeInfo.kolkataDateStr})`,
          payload: {
            habitName: gymHabit.name,
            completed: true,
            date: timeInfo.kolkataDateStr,
          },
          now,
        },
        proposalClient,
      );
      if (created) proposalsCreated++;

      text = buildGymCheckInText(gymWindow, gymHabit.name);
      replyMarkup = buildProposalReplyMarkup(proposal.id, {
        approve: "Yes",
        skip: "Not yet",
      });
    } else if (kind === "study") {
      const studyWindow = scheduleWindows.find(
        (w) => w.kind === "study" && w.isActive,
      );
      if (!studyWindow) {
        briefingsSkipped.push("study (skipped: no schedule window configured)");
        continue;
      }
      text = buildStudyKickoffText(studyWindow);
    } else if (kind === "weekly_review") {
      const review = await buildWeeklyReview({
        now,
        prisma: options?.prisma,
        completionFn: options?.completionFn,
      });
      text = review.text;
      pendingWeeklyTasks = review.focusTasks;
    }

    // Send to Telegram if chat ID is configured; record only after Telegram accepts
    let sendSuccess = false;
    if (myChatId && text) {
      try {
        const sendRes = await sendTelegramMessage(
          myChatId,
          text,
          options?.prisma,
          { replyMarkup, fetchImpl: options?.fetchImpl },
        );
        sendSuccess = sendRes.ok === true;
        if (!sendSuccess) {
          console.warn(
            `[Cron Dispatcher] Telegram rejected ${kind}:`,
            sendRes.error,
          );
        }
      } catch (err) {
        sendSuccess = false;
        console.warn(
          `[Cron Dispatcher] Failed to send ${kind} to Telegram:`,
          err,
        );
      }
    }

    if (sendSuccess) {
      await prisma.briefingDispatch.create({
        data: {
          kind,
          dispatchDate: timeInfo.dispatchDate,
          payload: text,
        },
      });
      briefingsDispatched.push(kind);

      // Create & send morning/weekly proposals only after Telegram accepted the briefing
      if (myChatId) {
        for (const item of pendingMorningItems) {
          const { proposal, created } = await createProposal(
            {
              source: "morning",
              kind: item.kind,
              summary: item.summary,
              payload: item.payload,
              now,
            },
            proposalClient,
          );
          if (created) proposalsCreated++;
          await sendProposalPromptToTelegram(myChatId, proposal, {
            prisma: options?.prisma,
            fetchImpl: options?.fetchImpl,
          });
        }

        for (const taskItem of pendingWeeklyTasks) {
          const { proposal, created } = await createProposal(
            {
              source: "weekly",
              kind: "create_task",
              summary: `Add task: ${taskItem.title}`,
              payload: {
                title: taskItem.title,
                priority: taskItem.priority,
                projectTag: taskItem.projectTag,
              },
              now,
            },
            proposalClient,
          );
          if (created) proposalsCreated++;
          await sendProposalPromptToTelegram(myChatId, proposal, {
            prisma: options?.prisma,
            fetchImpl: options?.fetchImpl,
          });
        }
      }
    } else {
      briefingsSkipped.push(
        !myChatId
          ? `${kind} (skipped: missing MY_TELEGRAM_CHAT_ID)`
          : !text
            ? `${kind} (skipped: empty briefing content)`
            : `${kind} (failed to send to Telegram; will retry on next cron invocation)`,
      );
    }
  }

  // Process Due Reminders (advance only after Telegram accepts)
  let remindersProcessed = 0;
  if (!options?.skipReminders) {
    const dueReminders = await getDueReminders(now);

    for (const reminder of dueReminders) {
      const reminderMsg = `⏰ *JARVIS REMINDER*\n\n${reminder.message || reminder.title}`;
      let reminderSent = false;

      if (myChatId && reminderMsg) {
        try {
          const sendRes = await sendTelegramMessage(
            myChatId,
            reminderMsg,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
          reminderSent = sendRes.ok === true;
          if (!reminderSent) {
            console.warn(
              `[Cron Dispatcher] Telegram rejected reminder ${reminder.id}:`,
              sendRes.error,
            );
          }
        } catch (err) {
          reminderSent = false;
          console.warn(
            `[Cron Dispatcher] Failed to send reminder ${reminder.id}:`,
            err,
          );
        }
      }

      if (reminderSent) {
        await advanceOrCompleteReminder(reminder.id);
        remindersProcessed++;
      }
    }
  }

  return {
    briefingsDispatched,
    briefingsSkipped,
    proposalsCreated,
    remindersProcessed,
  };
}
