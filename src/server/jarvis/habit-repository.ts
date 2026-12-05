/**
 * @file habit-repository.ts
 * @description Data access layer for user-defined JARVIS daily habits.
 *              Reads canonical habit names from HabitDefinition (zero compiled habit list),
 *              enforces single-entry-per-day idempotency via (habitName, logDate),
 *              and computes consecutive completion streaks.
 *
 * @responsibilities
 * - Validate habit names against active HabitDefinition records.
 * - Log or toggle habit completion for a specific calendar date.
 * - Calculate consecutive daily completion streaks.
 * - Provide today's completion dashboard metrics and weekly counts.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/profile-repository.ts: listHabitDefinitions
 *
 * @usedBy
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import {
  findHabitDefinitionByName,
  listHabitDefinitions,
  type ProfilePrismaClient,
} from "./profile-repository";

export interface HabitItemStatus {
  name: string;
  description: string | null;
  targetDays: number;
  completedToday: boolean;
  streak: number;
  notes: string | null;
}

export interface HabitLogRecord {
  id: string;
  habitName: string;
  logDate: Date;
  date: Date;
  completed: boolean;
  notes: string | null;
}

export interface HabitPrismaClient extends ProfilePrismaClient {
  habitLog: {
    upsert(args: unknown): Promise<HabitLogRecord>;
    findMany(args?: unknown): Promise<HabitLogRecord[]>;
  };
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
 * Resolves a habit name against active HabitDefinition records in the database.
 */
export async function resolveDefinedHabitName(
  input: string,
  client?: HabitPrismaClient,
): Promise<string> {
  const match = await findHabitDefinitionByName(input, client);
  if (!match) {
    const defined = await listHabitDefinitions(false, client);
    if (defined.length === 0) {
      throw new Error(
        `No habits are defined yet. Ask the user which habits they want to track before logging "${input}".`,
      );
    }
    throw new Error(
      `Habit "${input}" is not defined. Configured habits: ${defined.map((d) => d.name).join(", ")}`,
    );
  }
  return match.name;
}

/**
 * Logs or toggles habit completion for today (or a specified date).
 * Only succeeds if the habit exists in HabitDefinition.
 */
export async function logHabitEntry(
  input: {
    habitName: string;
    completed?: boolean;
    notes?: string;
    date?: Date;
  },
  client?: HabitPrismaClient,
): Promise<{ habitName: string; completed: boolean; logDate: Date }> {
  const prisma = client ?? (getPrisma() as unknown as HabitPrismaClient);
  const habitName = await resolveDefinedHabitName(input.habitName, prisma);
  const logDate = normalizeDateToDay(input.date || new Date());
  const completed = input.completed ?? true;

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

  if (!client) {
    const dateKey = logDate.toISOString().slice(0, 10);
    await Promise.allSettled([
      import("./hot-cache").then((m) => m.invalidateProfileHotCache()),
      import("./life-os/quick-action-service").then((m) =>
        m.invalidateQuickHabitIdempotency(habitName, dateKey),
      ),
    ]);
  }

  return { habitName, completed, logDate };
}

/**
 * Calculates current consecutive completion streak (in days) for a defined habit.
 */
export function computeConsecutiveHabitStreak(
  completedDates: Date[],
  referenceNow: Date = new Date(),
): number {
  if (completedDates.length === 0) return 0;

  const uniqueDayTimes = Array.from(
    new Set(completedDates.map((d) => normalizeDateToDay(d).getTime())),
  ).sort((a, b) => b - a);

  const today = normalizeDateToDay(referenceNow);
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);

  const mostRecentTime = uniqueDayTimes[0]!;
  if (
    mostRecentTime !== today.getTime() &&
    mostRecentTime !== yesterday.getTime()
  ) {
    return 0;
  }

  let streak = 0;
  let checkDate = new Date(mostRecentTime);

  for (const logTime of uniqueDayTimes) {
    if (logTime === checkDate.getTime()) {
      streak++;
      checkDate = new Date(checkDate);
      checkDate.setUTCDate(checkDate.getUTCDate() - 1);
    } else {
      break;
    }
  }

  return streak;
}

/**
 * Calculates current consecutive completion streak (in days) for a defined habit.
 */
export async function getHabitStreak(
  rawHabitName: string,
  client?: HabitPrismaClient,
): Promise<number> {
  const prisma = client ?? (getPrisma() as unknown as HabitPrismaClient);
  const habitName = await resolveDefinedHabitName(rawHabitName, prisma);

  const logs = await prisma.habitLog.findMany({
    where: {
      habitName,
      completed: true,
    },
    orderBy: { logDate: "desc" },
    take: 60,
  });

  const matching = logs.filter(
    (l) => l.habitName === habitName && l.completed === true,
  );
  return computeConsecutiveHabitStreak(matching.map((l) => l.logDate));
}

/**
 * Checks whether a defined habit is already completed on a specific date.
 */
export async function isHabitCompletedOnDate(
  habitName: string,
  date: Date = new Date(),
  client?: HabitPrismaClient,
): Promise<boolean> {
  const prisma = client ?? (getPrisma() as unknown as HabitPrismaClient);
  const logDate = normalizeDateToDay(date);
  const logs = await prisma.habitLog.findMany({
    where: {
      habitName,
      logDate,
      completed: true,
    },
  });
  return logs.length > 0;
}

/**
 * Retrieves today's completion status and streaks for all active user-defined habits
 * using a single batched 60-day query (eliminating per-habit N+1 streak queries).
 * Returns [] if the user has not defined any habits yet.
 */
export async function getTodayHabitsOverview(
  client?: HabitPrismaClient,
): Promise<HabitItemStatus[]> {
  const prisma = client ?? (getPrisma() as unknown as HabitPrismaClient);
  const definitions = await listHabitDefinitions(false, prisma);

  if (definitions.length === 0) {
    return [];
  }

  const now = new Date();
  const today = normalizeDateToDay(now);
  const todayTime = today.getTime();
  const sixtyDaysAgoUtc = new Date(today);
  sixtyDaysAgoUtc.setUTCDate(sixtyDaysAgoUtc.getUTCDate() - 60);
  const cutoffTime = sixtyDaysAgoUtc.getTime();
  const activeNames = definitions.map((d) => d.name);
  const activeSet = new Set(activeNames);

  const logs = await prisma.habitLog.findMany({
    where: {
      habitName: { in: activeNames },
      logDate: { gte: sixtyDaysAgoUtc },
    },
    orderBy: { logDate: "desc" },
    select: {
      habitName: true,
      logDate: true,
      completed: true,
      notes: true,
    },
  });

  const todayLogMap = new Map<
    string,
    { completed: boolean; notes: string | null }
  >();
  const completedDatesByHabit = new Map<string, Date[]>();

  for (const log of logs) {
    if (!activeSet.has(log.habitName)) continue;
    const day = normalizeDateToDay(log.logDate);
    const dayTime = day.getTime();
    if (dayTime < cutoffTime) continue;

    if (dayTime === todayTime && !todayLogMap.has(log.habitName)) {
      todayLogMap.set(log.habitName, {
        completed: Boolean(log.completed),
        notes: log.notes ?? null,
      });
    }

    if (log.completed) {
      const bucket = completedDatesByHabit.get(log.habitName);
      if (bucket) {
        bucket.push(day);
      } else {
        completedDatesByHabit.set(log.habitName, [day]);
      }
    }
  }

  return definitions.map((def) => {
    const todayLog = todayLogMap.get(def.name);
    const completedDates = completedDatesByHabit.get(def.name) ?? [];
    return {
      name: def.name,
      description: def.description,
      targetDays: def.targetDays,
      completedToday: todayLog?.completed ?? false,
      streak: computeConsecutiveHabitStreak(completedDates, now),
      notes: todayLog?.notes ?? null,
    };
  });
}

/**
 * Retrieves completion count for each active user-defined habit for the current Indian week (Mon–Sun).
 */
export async function getWeekHabitCompletions(
  date = new Date(),
  client?: HabitPrismaClient,
): Promise<Record<string, number>> {
  const prisma = client ?? (getPrisma() as unknown as HabitPrismaClient);
  const definitions = await listHabitDefinitions(false, prisma);
  const counts: Record<string, number> = {};

  for (const def of definitions) {
    counts[def.name] = 0;
  }

  if (definitions.length === 0) {
    return counts;
  }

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

  for (const log of logs) {
    if (log.habitName in counts) {
      counts[log.habitName] = (counts[log.habitName] ?? 0) + 1;
    }
  }

  return counts;
}
