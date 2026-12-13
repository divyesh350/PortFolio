/**
 * @file profile-repository.ts
 * @description Data access layer for user-configured personal goals (LifeGoal),
 *              custom daily habits (HabitDefinition), and schedule blocks (ScheduleWindow).
 *              Replaces all hardcoded personal targets so JARVIS stores only facts
 *              explicitly asked and answered by the user.
 *
 * @responsibilities
 * - CRUD and lookups for LifeGoal (loan principal, monthly target, income, family, relocation, custom).
 * - CRUD and lookups for HabitDefinition (replaces FIXED_HABIT_NAMES enum).
 * - CRUD and lookups for ScheduleWindow (replaces hardcoded gym days and study clock).
 * - Provide full profile snapshot and missing-slot diagnostics for onboarding & crons.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/categories.ts: WEEKDAYS constant
 *
 * @usedBy
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/habit-repository.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/chat-service.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { getPrisma } from "@/server/db/prisma";
import {
  getScheduleWindowDispatchSlot,
  isScheduleWindowActiveAt,
  isTodayInScheduleWindow,
  normalizeWeekdays,
  parseClockTimeToMinutes,
  type ScheduleDispatchSlot,
} from "./schedule-utils";

export {
  getScheduleWindowDispatchSlot,
  isScheduleWindowActiveAt,
  isTodayInScheduleWindow,
  normalizeWeekdays,
  parseClockTimeToMinutes,
  type ScheduleDispatchSlot,
};

export const CANONICAL_GOAL_KINDS = [
  "loan_principal",
  "monthly_loan_target",
  "income",
  "family_support",
  "relocation",
] as const;

export type CanonicalGoalKind = (typeof CANONICAL_GOAL_KINDS)[number];

export interface LifeGoalRecord {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  unit: string | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface HabitDefinitionRecord {
  id: string;
  name: string;
  description: string | null;
  targetDays: number;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ScheduleWindowRecord {
  id: string;
  name: string;
  kind: string;
  weekdays: string[];
  startTime: string;
  endTime: string | null;
  isActive: boolean;
  isPaused?: boolean;
  voiceBriefing?: boolean;
  rationale?: string | null;
  skillSlug?: string | null;
  skillEffort?: string | null;
  lastRunAt?: Date | null;
  lastRunStatus?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProfilePrismaClient {
  lifeGoal?: {
    findMany(args?: unknown): Promise<LifeGoalRecord[]>;
    findFirst(args: unknown): Promise<LifeGoalRecord | null>;
    create(args: { data: unknown }): Promise<LifeGoalRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<LifeGoalRecord>;
  };
  habitDefinition?: {
    findMany(args?: unknown): Promise<HabitDefinitionRecord[]>;
    findFirst(args: unknown): Promise<HabitDefinitionRecord | null>;
    create(args: { data: unknown }): Promise<HabitDefinitionRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<HabitDefinitionRecord>;
  };
  scheduleWindow?: {
    findMany(args?: unknown): Promise<ScheduleWindowRecord[]>;
    findFirst(args: unknown): Promise<ScheduleWindowRecord | null>;
    create(args: { data: unknown }): Promise<ScheduleWindowRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<ScheduleWindowRecord>;
  };
}

export interface UserProfileSnapshot {
  goals: LifeGoalRecord[];
  habits: HabitDefinitionRecord[];
  scheduleWindows: ScheduleWindowRecord[];
  isEmpty: boolean;
  missingSlots: string[];
}

/**
 * Lists all saved LifeGoal records ordered by kind and update time.
 */
export async function listLifeGoals(
  client?: ProfilePrismaClient,
): Promise<LifeGoalRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.lifeGoal) return [];
  return prisma.lifeGoal.findMany({
    orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Finds the first LifeGoal matching a given kind (e.g. "loan_principal", "income").
 */
export async function getLifeGoalByKind(
  kind: string,
  client?: ProfilePrismaClient,
): Promise<LifeGoalRecord | null> {
  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.lifeGoal) return null;
  return prisma.lifeGoal.findFirst({
    where: { kind: kind.trim().toLowerCase() },
    orderBy: { updatedAt: "desc" },
  });
}

/**
 * Creates or updates a LifeGoal record.
 * For canonical singleton kinds, updates existing row by kind if present.
 */
export async function upsertLifeGoal(
  input: {
    id?: string;
    title: string;
    kind: string;
    target?: number | null;
    current?: number | null;
    unit?: string | null;
    note?: string | null;
  },
  client?: ProfilePrismaClient,
): Promise<LifeGoalRecord> {
  const cleanTitle = input.title.trim();
  const cleanKind = input.kind.trim().toLowerCase();
  if (!cleanTitle) {
    throw new Error("Goal title cannot be empty.");
  }
  if (!cleanKind) {
    throw new Error("Goal kind cannot be empty.");
  }

  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.lifeGoal) {
    throw new Error("LifeGoal storage is unavailable.");
  }

  const existing = input.id
    ? await prisma.lifeGoal.findFirst({ where: { id: input.id } })
    : await prisma.lifeGoal.findFirst({ where: { kind: cleanKind } });

  const data = {
    title: cleanTitle,
    kind: cleanKind,
    target: input.target ?? null,
    current: input.current ?? null,
    unit: input.unit?.trim() || null,
    note: input.note?.trim() || null,
  };

  const saved = existing
    ? await prisma.lifeGoal.update({
        where: { id: existing.id },
        data: { ...data, updatedAt: new Date() },
      })
    : await prisma.lifeGoal.create({ data });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return saved;
}

/**
 * Lists user-defined habits from HabitDefinition.
 */
export async function listHabitDefinitions(
  includeInactive = false,
  client?: ProfilePrismaClient,
): Promise<HabitDefinitionRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.habitDefinition) return [];
  return prisma.habitDefinition.findMany({
    where: includeInactive ? undefined : { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Finds an active habit definition matching the input name case-insensitively.
 */
export async function findHabitDefinitionByName(
  rawName: string,
  client?: ProfilePrismaClient,
): Promise<HabitDefinitionRecord | null> {
  const clean = rawName.trim().toLowerCase();
  if (!clean) return null;
  const habits = await listHabitDefinitions(false, client);
  return habits.find((h) => h.name.toLowerCase() === clean) ?? null;
}

/**
 * Creates or updates a HabitDefinition in the database.
 */
export async function upsertHabitDefinition(
  input: {
    name: string;
    description?: string | null;
    targetDays?: number;
    isActive?: boolean;
  },
  client?: ProfilePrismaClient,
): Promise<HabitDefinitionRecord> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error("Habit name cannot be empty.");
  }

  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.habitDefinition) {
    throw new Error("HabitDefinition storage is unavailable.");
  }

  const allExisting = await prisma.habitDefinition.findMany();
  const existing = allExisting.find(
    (h) => h.name.toLowerCase() === cleanName.toLowerCase(),
  );

  const targetDays =
    typeof input.targetDays === "number" &&
    Number.isInteger(input.targetDays) &&
    input.targetDays >= 1 &&
    input.targetDays <= 7
      ? input.targetDays
      : (existing?.targetDays ?? 7);

  const saved = existing
    ? await prisma.habitDefinition.update({
        where: { id: existing.id },
        data: {
          name: cleanName,
          description:
            input.description !== undefined
              ? input.description?.trim() || null
              : existing.description,
          targetDays,
          isActive: input.isActive ?? true,
          updatedAt: new Date(),
        },
      })
    : await prisma.habitDefinition.create({
        data: {
          name: cleanName,
          description: input.description?.trim() || null,
          targetDays,
          isActive: input.isActive ?? true,
          sortOrder: allExisting.length,
        },
      });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return saved;
}

/**
 * Lists stored schedule windows (e.g. gym, study, or custom recurring blocks).
 */
export async function listScheduleWindows(
  includeInactive = false,
  client?: ProfilePrismaClient,
): Promise<ScheduleWindowRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.scheduleWindow) return [];
  return prisma.scheduleWindow.findMany({
    where: includeInactive ? undefined : { isActive: true },
    orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Finds the active schedule window matching a given name case-insensitively.
 */
export async function findScheduleWindowByName(
  name: string,
  includeInactive = false,
  client?: ProfilePrismaClient,
): Promise<ScheduleWindowRecord | null> {
  const cleanName = name.trim().toLowerCase();
  if (!cleanName) return null;
  const windows = await listScheduleWindows(includeInactive, client);
  return windows.find((w) => w.name.toLowerCase() === cleanName) ?? null;
}

/**
 * Creates or updates a ScheduleWindow record matched uniformly by name.
 */
export async function upsertScheduleWindow(
  input: {
    name: string;
    kind: string;
    weekdays: string[];
    startTime: string;
    endTime?: string | null;
    isActive?: boolean;
    isPaused?: boolean;
    voiceBriefing?: boolean;
    rationale?: string | null;
    skillSlug?: string | null;
    skillEffort?: string | null;
  },
  client?: ProfilePrismaClient,
): Promise<ScheduleWindowRecord> {
  const cleanName = input.name.trim();
  const cleanKind = input.kind.trim().toLowerCase() || "custom";
  const canonicalDays = normalizeWeekdays(input.weekdays);

  if (!cleanName) throw new Error("Schedule window name cannot be empty.");
  if (canonicalDays.length === 0) {
    throw new Error("At least one valid weekday is required.");
  }
  if (parseClockTimeToMinutes(input.startTime) === null) {
    throw new Error('Start time must be in 24-hour "HH:MM" format.');
  }
  if (input.endTime && parseClockTimeToMinutes(input.endTime) === null) {
    throw new Error('End time must be in 24-hour "HH:MM" format.');
  }

  const prisma = client ?? (getPrisma() as unknown as ProfilePrismaClient);
  if (!prisma.scheduleWindow) {
    throw new Error("ScheduleWindow storage is unavailable.");
  }

  const allExisting = await prisma.scheduleWindow.findMany();
  const existing = allExisting.find(
    (w) => w.name.toLowerCase() === cleanName.toLowerCase(),
  );

  const data = {
    name: cleanName,
    kind: cleanKind,
    weekdays: canonicalDays,
    startTime: input.startTime.trim(),
    endTime: input.endTime?.trim() || null,
    isActive: input.isActive ?? true,
    ...(input.isPaused !== undefined ? { isPaused: input.isPaused } : {}),
    ...(input.voiceBriefing !== undefined
      ? { voiceBriefing: input.voiceBriefing }
      : {}),
    ...(input.rationale !== undefined
      ? { rationale: input.rationale?.trim() || null }
      : {}),
    ...(input.skillSlug !== undefined
      ? { skillSlug: input.skillSlug?.trim() || null }
      : {}),
    ...(input.skillEffort !== undefined
      ? { skillEffort: input.skillEffort?.trim() || null }
      : {}),
  };

  const saved = existing
    ? await prisma.scheduleWindow.update({
        where: { id: existing.id },
        data: { ...data, updatedAt: new Date() },
      })
    : await prisma.scheduleWindow.create({ data });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return saved;
}

/**
 * Returns a complete snapshot of stored user facts and which core slots are still unset.
 */
export async function getUserProfileSnapshot(
  client?: ProfilePrismaClient,
): Promise<UserProfileSnapshot> {
  const [goals, habits, scheduleWindows] = await Promise.all([
    listLifeGoals(client),
    listHabitDefinitions(false, client),
    listScheduleWindows(false, client),
  ]);

  const goalKinds = new Set(goals.map((g) => g.kind));
  const missingSlots: string[] = [];

  if (!goalKinds.has("loan_principal")) missingSlots.push("loan_principal");
  if (!goalKinds.has("income")) missingSlots.push("income");
  if (habits.length === 0) missingSlots.push("habits");
  if (scheduleWindows.length === 0) {
    missingSlots.push("schedule_windows");
  }

  const isEmpty =
    goals.length === 0 && habits.length === 0 && scheduleWindows.length === 0;

  return {
    goals,
    habits,
    scheduleWindows,
    isEmpty,
    missingSlots,
  };
}
