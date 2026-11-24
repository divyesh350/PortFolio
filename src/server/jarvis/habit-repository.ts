/**
 * @file habit-repository.ts
 * @description Data access layer for JARVIS daily habits (Gym, Study, Protein, Spoken English, Micro-confidence).
 *              Ensures single-entry-per-day idempotency via (habitName, logDate) unique constraint
 *              and computes consecutive completion streaks.
 *
 * @responsibilities
 * - Log or toggle habit completion for a specific calendar date.
 * - Calculate consecutive daily completion streaks.
 * - Provide today's completion dashboard metrics for command center UI.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/life-targets.ts: FIXED_HABIT_NAMES constant
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { FIXED_HABIT_NAMES, type FixedHabitName } from "./life-targets";

export interface HabitItemStatus {
  name: FixedHabitName;
  completedToday: boolean;
  streak: number;
  notes: string | null;
}

/**
 * Normalizes a Date object to midnight UTC representing the calendar day in Asia/Kolkata.
 */
export function normalizeDateToDay(date = new Date()): Date {
  const kolkataDateStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return new Date(`${kolkataDateStr}T00:00:00.000Z`);
}

/**
 * Validates that the habit name is one of the 5 canonical PRD habits.
 */
export function normalizeHabitName(input: string): FixedHabitName {
  const trimmed = input.trim();
  const match = FIXED_HABIT_NAMES.find(
    (h) => h.toLowerCase() === trimmed.toLowerCase(),
  );
  if (!match) {
    throw new Error(
      `Invalid habit name "${input}". Allowed habits: ${FIXED_HABIT_NAMES.join(", ")}`,
    );
  }
  return match;
}

/**
 * Logs or toggles habit completion for today (or a specified date).
 * Idempotently upserts on the (habitName, logDate) unique compound index.
 */
export async function logHabitEntry(input: {
  habitName: string;
  completed?: boolean;
  notes?: string;
  date?: Date;
}): Promise<{ habitName: FixedHabitName; completed: boolean; logDate: Date }> {
  const habitName = normalizeHabitName(input.habitName);
  const logDate = normalizeDateToDay(input.date || new Date());
  const completed = input.completed ?? true;

  const prisma = getPrisma();

  await prisma.habitLog.upsert({
    where: {
      habitName_logDate: {
        habitName,
        logDate,
      },
    },
    update: {
      completed,
      notes: input.notes || null,
      updatedAt: new Date(),
    },
    create: {
      habitName,
      logDate,
      date: input.date || new Date(),
      completed,
      notes: input.notes || null,
    },
  });

  return { habitName, completed, logDate };
}

/**
 * Calculates current consecutive completion streak (in days) for a habit.
 */
export async function getHabitStreak(rawHabitName: string): Promise<number> {
  const habitName = normalizeHabitName(rawHabitName);
  const prisma = getPrisma();

  const logs = await prisma.habitLog.findMany({
    where: {
      habitName,
      completed: true,
    },
    orderBy: { logDate: "desc" },
    take: 60,
  });

  if (logs.length === 0) return 0;

  const today = normalizeDateToDay(new Date());
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);

  // Check if most recent completed log is today or yesterday
  const mostRecent = normalizeDateToDay(logs[0].logDate);
  const mostRecentTime = mostRecent.getTime();

  if (
    mostRecentTime !== today.getTime() &&
    mostRecentTime !== yesterday.getTime()
  ) {
    return 0; // Streak broken
  }

  let streak = 0;
  let checkDate = mostRecent;

  for (const log of logs) {
    const logDay = normalizeDateToDay(log.logDate);
    if (logDay.getTime() === checkDate.getTime()) {
      streak++;
      // Expected prior day
      checkDate = new Date(checkDate);
      checkDate.setUTCDate(checkDate.getUTCDate() - 1);
    } else {
      break;
    }
  }

  return streak;
}

/**
 * Retrieves today's completion status and streaks for all 5 canonical habits.
 */
export async function getTodayHabitsOverview(): Promise<HabitItemStatus[]> {
  const prisma = getPrisma();
  const today = normalizeDateToDay(new Date());

  const todayLogs = await prisma.habitLog.findMany({
    where: {
      logDate: today,
    },
  });

  const todayLogMap = new Map(todayLogs.map((l) => [l.habitName, l]));

  const results: HabitItemStatus[] = [];

  for (const habit of FIXED_HABIT_NAMES) {
    const log = todayLogMap.get(habit);
    const streak = await getHabitStreak(habit);

    results.push({
      name: habit,
      completedToday: log?.completed ?? false,
      streak,
      notes: log?.notes ?? null,
    });
  }

  return results;
}

/**
 * Retrieves completion count for each of the 5 canonical habits for the current Indian week (Monday through Sunday).
 */
export async function getWeekHabitCompletions(
  date = new Date(),
): Promise<Record<FixedHabitName, number>> {
  const prisma = getPrisma();

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  const day = parts.find((p) => p.type === "day")!.value;
  const weekday = parts.find((p) => p.type === "weekday")!.value;

  const weekdayMap: Record<string, number> = {
    Monday: 0,
    Tuesday: 1,
    Wednesday: 2,
    Thursday: 3,
    Friday: 4,
    Saturday: 5,
    Sunday: 6,
  };
  const offsetFromMonday = weekdayMap[weekday] ?? 0;

  const todayDay = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
  const mondayDay = new Date(todayDay);
  mondayDay.setUTCDate(mondayDay.getUTCDate() - offsetFromMonday);

  const sundayDay = new Date(mondayDay);
  sundayDay.setUTCDate(sundayDay.getUTCDate() + 6);

  const logs = await prisma.habitLog.findMany({
    where: {
      completed: true,
      logDate: {
        gte: mondayDay,
        lte: sundayDay,
      },
    },
    select: { habitName: true },
  });

  const counts: Record<FixedHabitName, number> = {
    Gym: 0,
    Study: 0,
    Protein: 0,
    "Spoken English": 0,
    "Micro-confidence": 0,
  };

  for (const log of logs) {
    if (log.habitName in counts) {
      counts[log.habitName as FixedHabitName]++;
    }
  }

  return counts;
}
