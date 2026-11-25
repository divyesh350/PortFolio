/**
 * @file briefing-dispatcher.ts
 * @description Schedules and dispatches the 4 canonical Indian Standard Time (IST) briefings
 *              and processes due reminder alerts via Telegram and database records.
 *
 * @responsibilities
 * - Calculate current Asia/Kolkata date, weekday, and minute boundaries.
 * - Enforce idempotency via unique (kind, dispatchDate) compound index in BriefingDispatch.
 * - Dispatch Morning (7:30 AM), Gym (Mon/Wed/Fri 7:15 PM), Study (Mon-Fri 9:15 PM),
 *   and Weekly Review (Sunday 6:00 PM) briefings.
 * - Query and advance / complete due Reminder records.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/finance-repository.ts: Debt & budget metrics
 * - src/server/jarvis/habit-repository.ts: Today habits & streaks
 * - src/server/jarvis/job-repository.ts: Job application metrics
 * - src/server/jarvis/life-targets.ts: Constants & gym check
 * - src/server/jarvis/llm-router.ts: Reasoning tier for weekly focus lines
 * - src/server/jarvis/reminder-repository.ts: Due reminders & advancement
 * - src/server/jarvis/task-repository.ts: Pending tasks
 * - src/server/jarvis/telegram-service.ts: Outbound messages
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { getFinanceSummary } from "./finance-repository";
import {
  getTodayHabitsOverview,
  getWeekHabitCompletions,
} from "./habit-repository";
import { getJobFunnelMetrics } from "./job-repository";
import {
  FIXED_HABIT_NAMES,
  formatINR,
  isGymDay,
  LIFE_TARGETS,
} from "./life-targets";
import { executeLlmCompletion } from "./llm-router";
import {
  type ProviderSecretStore,
  resolveTelegramSecret,
} from "./provider-secret-service";
import {
  advanceOrCompleteReminder,
  getDueReminders,
} from "./reminder-repository";
import { listTasks } from "./task-repository";
import { sendTelegramMessage } from "./telegram-service";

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
  const hour = parseInt(parts.find((p) => p.type === "hour")!.value, 10);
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

/**
 * Generates Morning Briefing (7:30 AM Daily):
 * Top 3 open tasks, today's 5 habits with streaks, and study reminder.
 */
export async function buildMorningBriefingText(): Promise<string> {
  const tasks = await listTasks({ status: "pending" });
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

  const habits = await getTodayHabitsOverview();
  const gymToday = isGymDay();

  let text = `🌅 *JARVIS Morning Briefing*\n\n`;

  // Top Tasks
  text += `🎯 *Top Focus Tasks:*\n`;
  if (topTasks.length === 0) {
    text += `• No pending tasks. Add sprints in /admin/jarvis.\n`;
  } else {
    for (const t of topTasks) {
      text += `• [${t.projectTag.toUpperCase()}] ${t.title} (${t.priority})\n`;
    }
  }

  // Habits
  text += `\n⚡ *Today's Habit Protocol:*\n`;
  for (const h of habits) {
    const status = h.completedToday ? "✅" : "⏳";
    const streakStr = h.streak > 0 ? ` (🔥 ${h.streak}d streak)` : "";
    text += `${status} ${h.name}${streakStr}\n`;
  }

  // Gym & Study Alerts
  text += `\n🏋️ *Physical:* ${
    gymToday
      ? "Today is a GYM DAY (Mon/Wed/Fri/Sat split). Pack protein and hit the workout."
      : "Rest day (no scheduled gym)."
  }\n`;
  text += `📚 *Study Block:* ${LIFE_TARGETS.study.startTime} – ${LIFE_TARGETS.study.endTime} IST tonight.\n`;

  return text.trim();
}

/**
 * Generates Gym Nudge (7:15 PM Mon/Wed/Fri).
 */
export function buildGymNudgeText(): string {
  return `🏋️ *JARVIS Gym Alert*\n\nIt is 7:15 PM IST. Today is a scheduled workout session (Mon/Wed/Fri/Sat split).\nTime to hit the iron, crush your sets, and log your protein target.`;
}

/**
 * Generates Study Kickoff (9:15 PM Mon-Fri).
 */
export function buildStudyKickoffText(): string {
  return `📚 *JARVIS Study Block Kickoff*\n\nIt is 9:15 PM IST. The nightly ${LIFE_TARGETS.study.startTime} – ${LIFE_TARGETS.study.endTime} deep focus session starts now.\nEliminate distractions, focus on coding and AI engineering, and build unstoppable momentum.`;
}

/**
 * Generates Weekly Review (Sunday 6:00 PM):
 * Habit completion for current India week (Mon–Sun), job applications by status, loan balance,
 * and 3 next-week focus lines from the reasoning tier.
 */
export async function buildWeeklyReviewText(now = new Date()): Promise<string> {
  const finance = await getFinanceSummary();
  const funnel = await getJobFunnelMetrics();
  const weekHabits = await getWeekHabitCompletions(now);

  // Call reasoning tier for 3 next-week focus lines
  let focusLines =
    "• Keep momentum in AI Engineer applications.\n• Maintain strict ₹15,000 monthly debt payoff allocation.\n• Execute all 4 workout sessions and nightly study blocks.";

  try {
    const prompt = `You are JARVIS co-pilot analyzing Divyesh's weekly performance.
Financial Status:
- Debt Paid: ₹${finance.loan.totalPaidRupees} / ₹${finance.loan.totalPrincipalRupees} (${finance.loan.percentPaid}%)
- Remaining Loan: ₹${finance.loan.remainingBalanceRupees}
- Monthly Savings: ₹${finance.monthly.savingsRupees}

Job Search Funnel:
- Total: ${funnel.metrics.total}
- Applied: ${funnel.metrics.applied}
- Interviews: ${funnel.metrics.interview}
- Offers: ${funnel.metrics.offer}

Weekly Habit Performance (Mon–Sun):
${FIXED_HABIT_NAMES.map((h) => `- ${h}: ${weekHabits[h]} days completed`).join("\n")}

Respond with EXACTLY 3 numbered or bulleted lines representing high-impact, realistic next-week focus recommendations for Divyesh. Keep each line under 15 words. Be direct and tactical.`;

    const completion = await executeLlmCompletion({
      messages: [{ role: "user", content: prompt }],
      tier: "reasoning",
    });
    if (completion.content) {
      focusLines = completion.content.trim();
    }
  } catch (err) {
    console.warn("[WeeklyReview] Reasoning completion fallback:", err);
  }

  let text = `📊 *JARVIS Sunday Weekly Review*\n\n`;
  text += `💰 *Debt Liquidation:*\n`;
  text += `• Cleared: ${formatINR(finance.loan.totalPaidRupees)} (${finance.loan.percentPaid}%)\n`;
  text += `• Remaining: ${formatINR(finance.loan.remainingBalanceRupees)}\n`;

  text += `\n💼 *Career Pipeline:*\n`;
  text += `• Total Applications: ${funnel.metrics.total}\n`;
  text += `• Applied: ${funnel.metrics.applied} | Interview: ${funnel.metrics.interview} | Offer: ${funnel.metrics.offer}\n`;

  text += `\n⚡ *Weekly Habit Performance (Mon–Sun):*\n`;
  for (const h of FIXED_HABIT_NAMES) {
    const target = h === "Gym" ? "4" : h === "Study" ? "5" : "7";
    text += `• ${h}: ${weekHabits[h]}/${target} days completed\n`;
  }

  text += `\n🚀 *Next Week Strategic Focus:*\n${focusLines}\n`;

  return text.trim();
}

/**
 * Determines which briefings are due based on Asia/Kolkata wall-clock time.
 */
export function getDueBriefingKinds(timeInfo: KolkataTimeInfo): BriefingKind[] {
  const kinds: BriefingKind[] = [];
  const { weekday, totalMinutes } = timeInfo;

  // 1. Morning Briefing: 7:30 AM Daily (totalMinutes >= 450)
  // Window: 7:30 AM to 1:00 PM IST (450 <= totalMinutes <= 780)
  if (totalMinutes >= 450 && totalMinutes <= 780) {
    kinds.push("morning");
  }

  // 2. Gym Nudge: 7:15 PM on Mon, Wed, Fri, Sat (19:15 = 1155 minutes)
  // Window: 7:15 PM to 9:00 PM IST (1155 <= totalMinutes <= 1260)
  if (
    (weekday === "Monday" ||
      weekday === "Wednesday" ||
      weekday === "Friday" ||
      weekday === "Saturday") &&
    totalMinutes >= 1155 &&
    totalMinutes <= 1260
  ) {
    kinds.push("gym");
  }

  // 3. Study Kickoff: 9:15 PM Mon-Fri (21:15 = 1275 minutes)
  // Window: 9:15 PM to 11:15 PM IST (1275 <= totalMinutes <= 1395)
  if (
    ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].includes(
      weekday,
    ) &&
    totalMinutes >= 1275 &&
    totalMinutes <= 1395
  ) {
    kinds.push("study");
  }

  // 4. Sunday Weekly Review: 6:00 PM Sunday (18:00 = 1080 minutes)
  // Window: 6:00 PM to 11:59 PM IST (1080 <= totalMinutes <= 1439)
  if (weekday === "Sunday" && totalMinutes >= 1080) {
    kinds.push("weekly_review");
  }

  return kinds;
}

export interface DispatchResult {
  briefingsDispatched: string[];
  briefingsSkipped: string[];
  remindersProcessed: number;
}

export interface BriefingPrismaClient {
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

/**
 * Master dispatcher triggered by Vercel Cron.
 * Evaluates due briefings, records sends idempotently in BriefingDispatch,
 * and processes due reminders.
 */
export async function executeCronDispatcher(options?: {
  forcedKind?: BriefingKind;
  now?: Date;
  prisma?: BriefingPrismaClient;
  skipReminders?: boolean;
}): Promise<DispatchResult> {
  const now = options?.now || new Date();
  const timeInfo = getKolkataTimeInfo(now);
  const prisma = options?.prisma || getPrisma();
  const myChatId = await resolveTelegramSecret(
    "telegram_chat",
    options?.prisma,
  );

  const kindsToCheck: BriefingKind[] = options?.forcedKind
    ? [options.forcedKind]
    : getDueBriefingKinds(timeInfo);

  const briefingsDispatched: string[] = [];
  const briefingsSkipped: string[] = [];

  for (const kind of kindsToCheck) {
    // Check if already dispatched for this India calendar date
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

    // Generate content
    let text = "";
    if (kind === "morning") {
      text = await buildMorningBriefingText();
    } else if (kind === "gym") {
      text = buildGymNudgeText();
    } else if (kind === "study") {
      text = buildStudyKickoffText();
    } else if (kind === "weekly_review") {
      text = await buildWeeklyReviewText(now);
    }

    // Send to Telegram if chat ID is configured; record only after Telegram accepts the send
    let sendSuccess = false;
    if (myChatId && text) {
      try {
        const sendRes = await sendTelegramMessage(
          myChatId,
          text,
          options?.prisma,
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
      // Record in BriefingDispatch unique constraint
      await prisma.briefingDispatch.create({
        data: {
          kind,
          dispatchDate: timeInfo.dispatchDate,
          payload: text,
        },
      });
      briefingsDispatched.push(kind);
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

  // 5. Process Due Reminders (advance only after Telegram accepts the send)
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
    remindersProcessed,
  };
}
