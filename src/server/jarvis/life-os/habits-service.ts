/**
 * @file habits-service.ts
 * @description Server-side read/write service for the Habit Studio (`/admin/habits` and
 *              `/api/admin/life-os/habits*`). Operates directly on `HabitDefinition` and
 *              reuses `logHabitEntry` and `computeConsecutiveHabitStreak` from
 *              `habit-repository.ts` without introducing any parallel habit tables.
 *
 * @responsibilities
 * - Hydrate active `HabitDefinition` rows with LifeArea, LifeGoal, streak, today status,
 *   Monday–Sunday IST weekly matrix, and 90-day IST heatmap.
 * - Validate and persist `cadence`, `scheduledDays` (`mon`..`sun`), `targetPerWeek`,
 *   `areaId`, and `goalId` on `HabitDefinition`.
 * - Keep `HabitLog.habitName` synchronized when renaming an existing habit.
 * - Refuse future-date toggles cleanly while toggling today/past days via `logHabitEntry`.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/habit-repository.ts: computeConsecutiveHabitStreak, logHabitEntry
 * - src/server/jarvis/life-os/habit-calendar.ts: pure IST matrix & heatmap aggregators
 * - src/server/jarvis/life-os/life-os-repository.ts: getLifeAreaById, listLifeAreas
 * - src/server/jarvis/life-os/life-os-schemas.ts: Zod schemas
 * - src/server/jarvis/life-os/life-os-service.ts: LifeOsError, HydratedGoalArea
 *
 * @usedBy
 * - src/app/api/admin/life-os/habits/route.ts
 * - src/app/api/admin/life-os/habits/[id]/route.ts
 * - src/app/api/admin/life-os/habits/[id]/log/route.ts
 * - src/app/admin/(dashboard)/habits/page.tsx
 * - tests/jarvis-v7-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import {
  computeConsecutiveHabitStreak,
  logHabitEntry,
  type HabitLogRecord,
  type HabitPrismaClient,
} from "../habit-repository";
import {
  buildHabitHeatmap,
  buildHabitWeeklyMatrix,
  isFutureIstCalendarDay,
  normalizeHabitScheduledDays,
  normalizeIstCalendarDay,
  resolveHabitScheduledDays,
  toIstDayKey,
  type HabitHeatmapCell,
  type HabitWeeklyRow,
  type IstWeekDaySlot,
  type ShortWeekdayKey,
} from "./habit-calendar";
import {
  getLifeAreaById,
  listLifeAreas,
  type LifeAreaRecord,
  type LifeOsPrismaClient,
} from "./life-os-repository";
import {
  createLifeOsHabitSchema,
  logHabitCellSchema,
  updateLifeOsHabitSchema,
  type CreateLifeOsHabitInput,
  type HabitCadence,
  type LogHabitCellInput,
  type UpdateLifeOsHabitInput,
} from "./life-os-schemas";
import {
  LifeOsError,
  type HydratedGoalArea,
  type LifeOsGoalRow,
} from "./life-os-service";

export interface HabitDefinitionFullRow {
  id: string;
  name: string;
  description: string | null;
  targetDays: number;
  cadence: string;
  scheduledDays: string[];
  targetPerWeek: number;
  areaId: string | null;
  goalId: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface HabitStudioPrismaClient extends LifeOsPrismaClient {
  habitDefinition: {
    findMany(args?: unknown): Promise<HabitDefinitionFullRow[]>;
    findFirst(args: unknown): Promise<HabitDefinitionFullRow | null>;
    findUnique?(args: {
      where: { id: string };
    }): Promise<HabitDefinitionFullRow | null>;
    create(args: { data: unknown }): Promise<HabitDefinitionFullRow>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<HabitDefinitionFullRow>;
    delete?(args: { where: { id: string } }): Promise<HabitDefinitionFullRow>;
  };
  habitLog: {
    upsert(args: unknown): Promise<HabitLogRecord>;
    findMany(args?: unknown): Promise<HabitLogRecord[]>;
    updateMany?(args: {
      where: unknown;
      data: unknown;
    }): Promise<{ count: number }>;
  };
  lifeGoal?: {
    findMany(args?: unknown): Promise<LifeOsGoalRow[]>;
    findUnique(args: { where: { id: string } }): Promise<LifeOsGoalRow | null>;
  };
}

export interface HydratedStudioHabit {
  id: string;
  name: string;
  description: string | null;
  cadence: HabitCadence;
  scheduledDays: ShortWeekdayKey[];
  targetPerWeek: number;
  areaId: string | null;
  area: HydratedGoalArea | null;
  goalId: string | null;
  goal: {
    id: string;
    title: string;
    horizon: string;
    goalType: string;
  } | null;
  isActive: boolean;
  sortOrder: number;
  completedToday: boolean;
  streak: number;
  weeklyRow: HabitWeeklyRow;
  recentCompletedDates: string[];
}

export interface HabitGoalOption {
  id: string;
  title: string;
  horizon: string;
  goalType: string;
}

export interface HabitsStudioPayload {
  habits: HydratedStudioHabit[];
  weekDays: IstWeekDaySlot[];
  heatmap: HabitHeatmapCell[];
  kpis: {
    todayCompletedCount: number;
    totalActiveHabits: number;
    bestActiveStreak: number;
    weeklyAdherencePct: number;
    completedScheduledCells: number;
    totalScheduledCells: number;
  };
  areas: LifeAreaRecord[];
  goals: HabitGoalOption[];
}

function resolveHabitClient(
  client?: HabitStudioPrismaClient,
): HabitStudioPrismaClient {
  return client ?? (getPrisma() as unknown as HabitStudioPrismaClient);
}

async function invalidateHotCacheIfLive(client?: HabitStudioPrismaClient) {
  if (!client) {
    await import("../hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }
}

async function assertValidAreaIfPresent(
  areaId: string | null | undefined,
  prisma: HabitStudioPrismaClient,
) {
  if (!areaId) return;
  const area = await getLifeAreaById(areaId, prisma);
  if (!area) {
    throw new LifeOsError(
      "Selected Life Area does not exist.",
      400,
      "INVALID_AREA",
    );
  }
}

async function assertValidGoalIfPresent(
  goalId: string | null | undefined,
  prisma: HabitStudioPrismaClient,
) {
  if (!goalId || !prisma.lifeGoal) return;
  const goal = await prisma.lifeGoal.findUnique({ where: { id: goalId } });
  if (!goal) {
    throw new LifeOsError("Selected Goal does not exist.", 400, "INVALID_GOAL");
  }
}

async function findHabitById(
  id: string,
  prisma: HabitStudioPrismaClient,
): Promise<HabitDefinitionFullRow | null> {
  if (typeof prisma.habitDefinition.findUnique === "function") {
    return prisma.habitDefinition.findUnique({ where: { id } });
  }
  return prisma.habitDefinition.findFirst({ where: { id } });
}

function resolveCadenceConfiguration(input: {
  cadence: HabitCadence;
  scheduledDays?: ReadonlyArray<string>;
  targetPerWeek?: number;
}): {
  cadence: HabitCadence;
  scheduledDays: ShortWeekdayKey[];
  targetPerWeek: number;
} {
  if (input.cadence === "daily") {
    const days = resolveHabitScheduledDays({ cadence: "daily" });
    return {
      cadence: "daily",
      scheduledDays: days,
      targetPerWeek: input.targetPerWeek ?? 7,
    };
  }

  if (input.cadence === "weekdays") {
    const days = resolveHabitScheduledDays({ cadence: "weekdays" });
    return {
      cadence: "weekdays",
      scheduledDays: days,
      targetPerWeek: input.targetPerWeek ?? 5,
    };
  }

  const normalizedCustom = normalizeHabitScheduledDays(input.scheduledDays);
  if (normalizedCustom.length === 0) {
    throw new LifeOsError(
      "Select at least one day for a custom habit cadence.",
      400,
      "INVALID_SCHEDULED_DAYS",
    );
  }
  return {
    cadence: "custom",
    scheduledDays: normalizedCustom,
    targetPerWeek: input.targetPerWeek ?? normalizedCustom.length,
  };
}

function normalizeCadenceLabel(raw: string | null | undefined): HabitCadence {
  const clean = (raw ?? "daily").trim().toLowerCase();
  if (clean === "weekdays" || clean === "custom") return clean;
  return "daily";
}

/**
 * Loads all active habits, area/goal titles, streaks, IST Monday–Sunday matrix,
 * and 90-day IST heatmap for Habit Studio.
 */
export async function getHabitsStudioData(
  options?: { now?: Date },
  client?: HabitStudioPrismaClient,
): Promise<HabitsStudioPayload> {
  const prisma = resolveHabitClient(client);
  const now = options?.now ?? new Date();
  const todayDay = normalizeIstCalendarDay(now);
  const cutoff = new Date(todayDay);
  cutoff.setUTCDate(cutoff.getUTCDate() - 96);

  const [rawHabits, areas, rawGoals] = await Promise.all([
    prisma.habitDefinition.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    listLifeAreas({ includeArchived: false }, prisma),
    prisma.lifeGoal
      ? prisma.lifeGoal.findMany({ orderBy: [{ createdAt: "asc" }] })
      : Promise.resolve([]),
  ]);

  const activeHabits = rawHabits.filter((h) => h.isActive !== false);
  const activeNames = activeHabits.map((h) => h.name);

  const logs: HabitLogRecord[] =
    activeNames.length > 0
      ? await prisma.habitLog.findMany({
          where: {
            habitName: { in: activeNames },
            logDate: { gte: cutoff },
          },
          orderBy: { logDate: "desc" },
        })
      : [];

  const areaById = new Map(areas.map((a) => [a.id, a]));
  const goalById = new Map(rawGoals.map((g) => [g.id, g]));

  const matrix = buildHabitWeeklyMatrix({
    habits: activeHabits,
    logs,
    referenceNow: now,
  });
  const heatmap = buildHabitHeatmap({
    habits: activeHabits,
    logs,
    referenceNow: now,
    days: 90,
  });

  const todayKey = toIstDayKey(now);
  const completedDatesByHabit = new Map<string, Set<string>>();
  for (const log of logs) {
    if (!log.completed) continue;
    const key = toIstDayKey(log.logDate);
    const set = completedDatesByHabit.get(log.habitName) ?? new Set<string>();
    set.add(key);
    completedDatesByHabit.set(log.habitName, set);
  }

  const rowByHabitId = new Map(matrix.rows.map((r) => [r.habitId, r]));

  const habits: HydratedStudioHabit[] = activeHabits.map((def) => {
    const cadence = normalizeCadenceLabel(def.cadence);
    const scheduledDays = resolveHabitScheduledDays({
      cadence,
      scheduledDays: def.scheduledDays,
    });
    const completedKeySet =
      completedDatesByHabit.get(def.name) ?? new Set<string>();
    const sortedKeys = Array.from(completedKeySet).sort((a, b) =>
      b.localeCompare(a),
    );
    const completedDates = sortedKeys.map((k) => normalizeIstCalendarDay(k));
    const streak = computeConsecutiveHabitStreak(completedDates, now);
    const completedToday = completedKeySet.has(todayKey);

    const areaRow = def.areaId ? areaById.get(def.areaId) : undefined;
    const goalRow = def.goalId ? goalById.get(def.goalId) : undefined;

    return {
      id: def.id,
      name: def.name,
      description: def.description ?? null,
      cadence,
      scheduledDays,
      targetPerWeek:
        def.targetPerWeek || def.targetDays || scheduledDays.length || 7,
      areaId: def.areaId ?? null,
      area: areaRow
        ? {
            id: areaRow.id,
            slug: areaRow.slug,
            name: areaRow.name,
            icon: areaRow.icon,
            colorToken: areaRow.colorToken,
          }
        : null,
      goalId: def.goalId ?? null,
      goal: goalRow
        ? {
            id: goalRow.id,
            title: goalRow.title,
            horizon: goalRow.horizon,
            goalType: goalRow.goalType,
          }
        : null,
      isActive: def.isActive,
      sortOrder: def.sortOrder,
      completedToday,
      streak,
      weeklyRow: rowByHabitId.get(def.id)!,
      recentCompletedDates: sortedKeys.slice(0, 30),
    };
  });

  const todayCompletedCount = habits.filter((h) => h.completedToday).length;
  const bestActiveStreak = habits.reduce(
    (max, h) => Math.max(max, h.streak),
    0,
  );

  return {
    habits,
    weekDays: matrix.weekDays,
    heatmap,
    kpis: {
      todayCompletedCount,
      totalActiveHabits: habits.length,
      bestActiveStreak,
      weeklyAdherencePct: matrix.weeklyAdherencePct,
      completedScheduledCells: matrix.completedScheduledCells,
      totalScheduledCells: matrix.totalScheduledCells,
    },
    areas,
    goals: rawGoals.map((g) => ({
      id: g.id,
      title: g.title,
      horizon: g.horizon,
      goalType: g.goalType,
    })),
  };
}

/**
 * Creates a new `HabitDefinition` row with cadence, short `scheduledDays` keys (`mon`..`sun`),
 * `targetPerWeek`, and optional `areaId` / `goalId` links.
 */
export async function createLifeOsHabit(
  input: CreateLifeOsHabitInput,
  client?: HabitStudioPrismaClient,
): Promise<HabitDefinitionFullRow> {
  const parsed = createLifeOsHabitSchema.parse(input);
  const prisma = resolveHabitClient(client);

  await assertValidAreaIfPresent(parsed.areaId, prisma);
  await assertValidGoalIfPresent(parsed.goalId, prisma);

  const allExisting = await prisma.habitDefinition.findMany();
  const duplicate = allExisting.find(
    (h) => h.name.toLowerCase() === parsed.name.toLowerCase(),
  );
  if (duplicate) {
    throw new LifeOsError(
      `A habit named "${duplicate.name}" already exists.`,
      409,
      "DUPLICATE_HABIT",
    );
  }

  const cadenceCfg = resolveCadenceConfiguration({
    cadence: parsed.cadence,
    scheduledDays: parsed.scheduledDays,
    targetPerWeek: parsed.targetPerWeek,
  });

  const created = await prisma.habitDefinition.create({
    data: {
      name: parsed.name,
      description: parsed.description ?? null,
      cadence: cadenceCfg.cadence,
      scheduledDays: cadenceCfg.scheduledDays,
      targetPerWeek: cadenceCfg.targetPerWeek,
      targetDays: cadenceCfg.targetPerWeek,
      areaId: parsed.areaId ?? null,
      goalId: parsed.goalId ?? null,
      isActive: parsed.isActive,
      sortOrder: allExisting.length,
    },
  });

  await invalidateHotCacheIfLive(client);
  return created;
}

/**
 * Updates an existing `HabitDefinition` row by ID and keeps `HabitLog.habitName`
 * synchronized when renamed.
 */
export async function updateLifeOsHabit(
  id: string,
  input: UpdateLifeOsHabitInput,
  client?: HabitStudioPrismaClient,
): Promise<HabitDefinitionFullRow> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Habit id is required.", 400, "INVALID_ID");
  }

  const parsed = updateLifeOsHabitSchema.parse(input);
  const prisma = resolveHabitClient(client);

  const existing = await findHabitById(cleanId, prisma);
  if (!existing) {
    throw new LifeOsError("Habit not found.", 404, "NOT_FOUND");
  }

  if (parsed.areaId !== undefined) {
    await assertValidAreaIfPresent(parsed.areaId, prisma);
  }
  if (parsed.goalId !== undefined) {
    await assertValidGoalIfPresent(parsed.goalId, prisma);
  }

  if (
    parsed.name &&
    parsed.name.toLowerCase() !== existing.name.toLowerCase()
  ) {
    const allExisting = await prisma.habitDefinition.findMany();
    const conflict = allExisting.find(
      (h) =>
        h.id !== cleanId && h.name.toLowerCase() === parsed.name!.toLowerCase(),
    );
    if (conflict) {
      throw new LifeOsError(
        `A habit named "${conflict.name}" already exists.`,
        409,
        "DUPLICATE_HABIT",
      );
    }
  }

  const nextCadence = parsed.cadence ?? normalizeCadenceLabel(existing.cadence);
  const cadenceUpdated =
    parsed.cadence !== undefined ||
    parsed.scheduledDays !== undefined ||
    parsed.targetPerWeek !== undefined;

  const resolvedCadence = cadenceUpdated
    ? resolveCadenceConfiguration({
        cadence: nextCadence,
        scheduledDays: parsed.scheduledDays ?? existing.scheduledDays,
        targetPerWeek:
          parsed.targetPerWeek ??
          (parsed.cadence !== undefined || parsed.scheduledDays !== undefined
            ? undefined
            : existing.targetPerWeek),
      })
    : null;

  const data: Record<string, unknown> = {
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.description !== undefined
      ? { description: parsed.description ?? null }
      : {}),
    ...(resolvedCadence
      ? {
          cadence: resolvedCadence.cadence,
          scheduledDays: resolvedCadence.scheduledDays,
          targetPerWeek: resolvedCadence.targetPerWeek,
          targetDays: resolvedCadence.targetPerWeek,
        }
      : {}),
    ...(parsed.areaId !== undefined ? { areaId: parsed.areaId ?? null } : {}),
    ...(parsed.goalId !== undefined ? { goalId: parsed.goalId ?? null } : {}),
    ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
    updatedAt: new Date(),
  };

  const previousName = existing.name;

  const updated = await prisma.habitDefinition.update({
    where: { id: cleanId },
    data,
  });

  if (
    parsed.name &&
    parsed.name !== previousName &&
    typeof prisma.habitLog.updateMany === "function"
  ) {
    await prisma.habitLog.updateMany({
      where: { habitName: previousName },
      data: { habitName: parsed.name },
    });
  }

  await invalidateHotCacheIfLive(client);
  return updated;
}

/**
 * Deletes a `HabitDefinition` row by ID.
 */
export async function deleteLifeOsHabit(
  id: string,
  client?: HabitStudioPrismaClient,
): Promise<HabitDefinitionFullRow> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Habit id is required.", 400, "INVALID_ID");
  }
  const prisma = resolveHabitClient(client);
  const existing = await findHabitById(cleanId, prisma);
  if (!existing) {
    throw new LifeOsError("Habit not found.", 404, "NOT_FOUND");
  }

  if (typeof prisma.habitDefinition.delete === "function") {
    const deleted = await prisma.habitDefinition.delete({
      where: { id: cleanId },
    });
    await invalidateHotCacheIfLive(client);
    return deleted;
  }

  const deactivated = await prisma.habitDefinition.update({
    where: { id: cleanId },
    data: { isActive: false, updatedAt: new Date() },
  });
  await invalidateHotCacheIfLive(client);
  return deactivated;
}

/**
 * Logs or toggles a habit entry for today or a past Asia/Kolkata calendar date
 * via `logHabitEntry`. Refuses future dates cleanly.
 */
export async function toggleLifeOsHabitDay(
  id: string,
  input: LogHabitCellInput,
  options?: { now?: Date },
  client?: HabitStudioPrismaClient,
): Promise<HabitsStudioPayload> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Habit id is required.", 400, "INVALID_ID");
  }

  const parsed = logHabitCellSchema.parse(input);
  const now = options?.now ?? new Date();

  if (isFutureIstCalendarDay(parsed.dateKey, now)) {
    throw new LifeOsError(
      "Cannot log habit completion for a future date.",
      400,
      "FUTURE_DATE_FORBIDDEN",
    );
  }

  const prisma = resolveHabitClient(client);
  const existing = await findHabitById(cleanId, prisma);
  if (!existing) {
    throw new LifeOsError("Habit not found.", 404, "NOT_FOUND");
  }

  await logHabitEntry(
    {
      habitName: existing.name,
      completed: parsed.completed,
      notes: parsed.notes ?? undefined,
      date: new Date(`${parsed.dateKey}T12:00:00+05:30`),
    },
    client ? (client as unknown as HabitPrismaClient) : undefined,
  );

  return getHabitsStudioData({ now }, client);
}
