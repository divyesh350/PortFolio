/**
 * @file habit-calendar.ts
 * @description Pure, deterministic Asia/Kolkata habit matrix, 90-day consistency heatmap,
 *              weekly adherence, future-day guard, and category budget alert helpers for
 *              JARVIS v7 Milestone 3. Contains zero database or I/O imports.
 *
 * @responsibilities
 * - Normalize habit `scheduledDays` (both short `mon`..`sun` keys and legacy full weekday names).
 * - Resolve effective scheduled days for `daily`, `weekdays`, and `custom` cadences.
 * - Build Monday–Sunday Asia/Kolkata weekly check-in matrices using IST calendar day keys.
 * - Build 90-day Asia/Kolkata consistency heatmaps with intensity levels and hover/focus tooltips.
 * - Compute weekly adherence (`completed scheduled cells / scheduled cells this week`).
 * - Refuse future IST dates cleanly via `isFutureIstCalendarDay`.
 * - Evaluate category budget utilization thresholds (`neutral` <80%, `amber` 80–99%, `rose` >=100%).
 *
 * @dependencies
 * - src/lib/ist-format.ts: formatIstDate
 * - src/server/jarvis/life-os/progress-engine.ts: getIstCalendarDayKey
 *
 * @usedBy
 * - src/server/jarvis/life-os/habits-service.ts
 * - src/server/jarvis/life-os/finance-os-helpers.ts
 * - src/components/admin/life-os/habits-dashboard.tsx
 * - tests/jarvis-v7-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { formatIstDate } from "@/lib/ist-format";
import { getIstCalendarDayKey } from "./progress-engine";

export const SHORT_WEEKDAY_KEYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;

export type ShortWeekdayKey = (typeof SHORT_WEEKDAY_KEYS)[number];

export const WEEKDAY_SHORT_LABELS: Record<ShortWeekdayKey, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

const WEEKDAY_PREFIX_TO_KEY: Record<string, ShortWeekdayKey> = {
  mon: "mon",
  tue: "tue",
  wed: "wed",
  thu: "thu",
  fri: "fri",
  sat: "sat",
  sun: "sun",
};

const SHORT_MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface HabitCalendarDefinitionInput {
  id: string;
  name: string;
  cadence?: string | null;
  scheduledDays?: ReadonlyArray<string> | null;
  targetPerWeek?: number | null;
  targetDays?: number | null;
  isActive?: boolean;
}

export interface HabitCalendarLogInput {
  habitName: string;
  logDate: Date | string;
  completed: boolean;
  notes?: string | null;
}

export interface IstWeekDaySlot {
  dateKey: string;
  dayKey: ShortWeekdayKey;
  shortLabel: string;
  dayNumber: number;
  dateLabel: string;
  isToday: boolean;
  isFuture: boolean;
}

export interface HabitWeeklyCell {
  dateKey: string;
  dayKey: ShortWeekdayKey;
  scheduled: boolean;
  completed: boolean;
  isToday: boolean;
  isFuture: boolean;
}

export interface HabitWeeklyRow {
  habitId: string;
  habitName: string;
  cells: HabitWeeklyCell[];
  completedCount: number;
  scheduledCount: number;
  completedScheduledCount: number;
  adherencePct: number;
}

export interface HabitWeeklyMatrixResult {
  weekDays: IstWeekDaySlot[];
  rows: HabitWeeklyRow[];
  completedScheduledCells: number;
  totalScheduledCells: number;
  weeklyAdherencePct: number;
}

export interface HabitHeatmapCell {
  dateKey: string;
  dayKey: ShortWeekdayKey;
  dateLabel: string;
  completedCount: number;
  totalActive: number;
  completedNames: string[];
  intensity: 0 | 1 | 2 | 3 | 4;
  tooltip: string;
  isToday: boolean;
}

export type BudgetAlertLevel = "neutral" | "amber" | "rose";

export interface BudgetAlertStatus {
  percent: number;
  rawPercent: number;
  level: BudgetAlertLevel;
  isWarning: boolean;
  isOverBudget: boolean;
}

function istDayKeyToUtcDate(dayKey: string): Date {
  const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10));
  return new Date(Date.UTC(y!, m! - 1, d!));
}

function utcDateToDayKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function utcDayIndexToShortKey(utcDay: number): ShortWeekdayKey {
  // JS getUTCDay(): 0 = Sun, 1 = Mon, ..., 6 = Sat
  const map: readonly ShortWeekdayKey[] = [
    "sun",
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat",
  ];
  return map[utcDay] ?? "mon";
}

function formatDayKeyCompact(dayKey: string): string {
  const dt = istDayKeyToUtcDate(dayKey);
  const day = dt.getUTCDate();
  const month = SHORT_MONTH_LABELS[dt.getUTCMonth()] ?? "Jan";
  return `${day} ${month}`;
}

/**
 * Normalizes a Date or YYYY-MM-DD key to midnight UTC representing the Asia/Kolkata calendar day,
 * matching `normalizeDateToDay` in `habit-repository.ts`.
 */
export function normalizeIstCalendarDay(
  input: Date | string = new Date(),
): Date {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return new Date(`${input.trim()}T00:00:00.000Z`);
  }
  const key = getIstCalendarDayKey(input);
  if (!key) {
    throw new Error("Invalid date provided for Asia/Kolkata normalization.");
  }
  return new Date(`${key}T00:00:00.000Z`);
}

/**
 * Returns the canonical `YYYY-MM-DD` Asia/Kolkata day key for a Date or date string.
 */
export function toIstDayKey(input: Date | string = new Date()): string {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const key = getIstCalendarDayKey(input);
  if (!key) {
    throw new Error("Invalid date provided for Asia/Kolkata day key.");
  }
  return key;
}

/**
 * Returns true if the target date/key falls strictly after today's Asia/Kolkata calendar date.
 */
export function isFutureIstCalendarDay(
  target: Date | string,
  referenceNow: Date = new Date(),
): boolean {
  const targetKey = toIstDayKey(target);
  const todayKey = toIstDayKey(referenceNow);
  return targetKey > todayKey;
}

/**
 * Normalizes weekday inputs (`"mon"`, `"Monday"`, `"wednesday"`, `"FRI"`) into deduplicated
 * canonical short keys (`"mon"` .. `"sun"`) ordered Monday through Sunday.
 */
export function normalizeHabitScheduledDays(
  rawDays: ReadonlyArray<string> | null | undefined,
): ShortWeekdayKey[] {
  if (!rawDays || rawDays.length === 0) return [];
  const matched = new Set<ShortWeekdayKey>();
  for (const raw of rawDays) {
    const clean = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (clean.length < 3) continue;
    const key = WEEKDAY_PREFIX_TO_KEY[clean.slice(0, 3)];
    if (key) matched.add(key);
  }
  return SHORT_WEEKDAY_KEYS.filter((k) => matched.has(k));
}

/**
 * Resolves the effective scheduled weekday keys for a habit based on `cadence` and `scheduledDays`.
 * Legacy full weekday names stored in `scheduledDays` are accepted seamlessly.
 */
export function resolveHabitScheduledDays(habit: {
  cadence?: string | null;
  scheduledDays?: ReadonlyArray<string> | null;
}): ShortWeekdayKey[] {
  const cadence = (habit.cadence ?? "daily").trim().toLowerCase();
  if (cadence === "weekdays") {
    return ["mon", "tue", "wed", "thu", "fri"];
  }
  if (cadence === "custom") {
    return normalizeHabitScheduledDays(habit.scheduledDays);
  }
  return [...SHORT_WEEKDAY_KEYS];
}

/**
 * Builds the 7-day Monday–Sunday Asia/Kolkata week slots containing `referenceNow`.
 */
export function getIstWeekDays(
  referenceNow: Date = new Date(),
): IstWeekDaySlot[] {
  const todayKey = toIstDayKey(referenceNow);
  const todayUtc = istDayKeyToUtcDate(todayKey);
  const utcDay = todayUtc.getUTCDay(); // 0=Sun..6=Sat
  const offsetFromMonday = (utcDay + 6) % 7;

  const mondayUtc = new Date(todayUtc);
  mondayUtc.setUTCDate(mondayUtc.getUTCDate() - offsetFromMonday);

  const slots: IstWeekDaySlot[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(mondayUtc);
    d.setUTCDate(mondayUtc.getUTCDate() + i);
    const dateKey = utcDateToDayKey(d);
    const dayKey = SHORT_WEEKDAY_KEYS[i]!;
    slots.push({
      dateKey,
      dayKey,
      shortLabel: WEEKDAY_SHORT_LABELS[dayKey],
      dayNumber: d.getUTCDate(),
      dateLabel: formatDayKeyCompact(dateKey),
      isToday: dateKey === todayKey,
      isFuture: dateKey > todayKey,
    });
  }

  return slots;
}

function buildCompletedLogIndex(
  logs: ReadonlyArray<HabitCalendarLogInput>,
): Set<string> {
  const completedKeys = new Set<string>();
  for (const log of logs) {
    if (!log.completed) continue;
    const key = getIstCalendarDayKey(log.logDate);
    if (!key) continue;
    completedKeys.add(`${log.habitName}\0${key}`);
  }
  return completedKeys;
}

/**
 * Aggregates active habits and logs into a Monday–Sunday Asia/Kolkata weekly check-in matrix
 * with per-habit adherence and overall weekly adherence (`completed scheduled / scheduled`).
 */
export function buildHabitWeeklyMatrix(params: {
  habits: ReadonlyArray<HabitCalendarDefinitionInput>;
  logs: ReadonlyArray<HabitCalendarLogInput>;
  referenceNow?: Date;
}): HabitWeeklyMatrixResult {
  const referenceNow = params.referenceNow ?? new Date();
  const weekDays = getIstWeekDays(referenceNow);
  const completedIndex = buildCompletedLogIndex(params.logs);
  const activeHabits = params.habits.filter((h) => h.isActive !== false);

  let totalScheduledCells = 0;
  let completedScheduledCells = 0;

  const rows: HabitWeeklyRow[] = activeHabits.map((habit) => {
    const scheduledSet = new Set(resolveHabitScheduledDays(habit));
    let completedCount = 0;
    let scheduledCount = 0;
    let completedScheduledCount = 0;

    const cells: HabitWeeklyCell[] = weekDays.map((day) => {
      const scheduled = scheduledSet.has(day.dayKey);
      const completed = completedIndex.has(`${habit.name}\0${day.dateKey}`);

      if (completed) completedCount++;
      if (scheduled) scheduledCount++;
      if (scheduled && completed) completedScheduledCount++;

      return {
        dateKey: day.dateKey,
        dayKey: day.dayKey,
        scheduled,
        completed,
        isToday: day.isToday,
        isFuture: day.isFuture,
      };
    });

    totalScheduledCells += scheduledCount;
    completedScheduledCells += completedScheduledCount;

    return {
      habitId: habit.id,
      habitName: habit.name,
      cells,
      completedCount,
      scheduledCount,
      completedScheduledCount,
      adherencePct:
        scheduledCount > 0
          ? Math.min(
              100,
              Math.round((completedScheduledCount / scheduledCount) * 100),
            )
          : 0,
    };
  });

  const weeklyAdherencePct =
    totalScheduledCells > 0
      ? Math.min(
          100,
          Math.round((completedScheduledCells / totalScheduledCells) * 100),
        )
      : 0;

  return {
    weekDays,
    rows,
    completedScheduledCells,
    totalScheduledCells,
    weeklyAdherencePct,
  };
}

/**
 * Computes 0–4 heatmap intensity from completed active habits count vs total active habits.
 * Level 4 corresponds to 100% completion of active habits on that day.
 */
export function computeHeatmapIntensity(
  completedCount: number,
  totalActive: number,
): 0 | 1 | 2 | 3 | 4 {
  if (completedCount <= 0 || totalActive <= 0) return 0;
  const ratio = completedCount / totalActive;
  if (ratio >= 1) return 4;
  if (ratio >= 0.66) return 3;
  if (ratio >= 0.34) return 2;
  return 1;
}

/**
 * Builds a 90-day Asia/Kolkata consistency heatmap ending on `referenceNow` (IST).
 * Intensity reflects how many active habits were completed; tooltip lists IST date + names.
 */
export function buildHabitHeatmap(params: {
  habits: ReadonlyArray<HabitCalendarDefinitionInput>;
  logs: ReadonlyArray<HabitCalendarLogInput>;
  referenceNow?: Date;
  days?: number;
}): HabitHeatmapCell[] {
  const referenceNow = params.referenceNow ?? new Date();
  const totalDays = Math.max(1, params.days ?? 90);
  const todayKey = toIstDayKey(referenceNow);
  const todayUtc = istDayKeyToUtcDate(todayKey);

  const activeHabits = params.habits.filter((h) => h.isActive !== false);
  const activeNamesOrder = activeHabits.map((h) => h.name);
  const activeNameSet = new Set(activeNamesOrder);

  const completedByDate = new Map<string, Set<string>>();
  for (const log of params.logs) {
    if (!log.completed || !activeNameSet.has(log.habitName)) continue;
    const key = getIstCalendarDayKey(log.logDate);
    if (!key) continue;
    const bucket = completedByDate.get(key) ?? new Set<string>();
    bucket.add(log.habitName);
    completedByDate.set(key, bucket);
  }

  const cells: HabitHeatmapCell[] = [];
  const totalActive = activeHabits.length;

  for (let offset = totalDays - 1; offset >= 0; offset--) {
    const d = new Date(todayUtc);
    d.setUTCDate(todayUtc.getUTCDate() - offset);
    const dateKey = utcDateToDayKey(d);
    const dayKey = utcDayIndexToShortKey(d.getUTCDay());
    const dateLabel =
      formatIstDate(`${dateKey}T12:00:00+05:30`) ??
      formatDayKeyCompact(dateKey);

    const bucket = completedByDate.get(dateKey);
    const completedNames = bucket
      ? activeNamesOrder.filter((name) => bucket.has(name))
      : [];
    const completedCount = completedNames.length;
    const intensity = computeHeatmapIntensity(completedCount, totalActive);

    const tooltip =
      completedCount > 0
        ? `${dateLabel} · ${completedCount}/${totalActive} completed: ${completedNames.join(", ")}`
        : `${dateLabel} · 0 completed`;

    cells.push({
      dateKey,
      dayKey,
      dateLabel,
      completedCount,
      totalActive,
      completedNames,
      intensity,
      tooltip,
      isToday: dateKey === todayKey,
    });
  }

  return cells;
}

/**
 * Evaluates category budget alert thresholds:
 * - under 80%: `"neutral"`
 * - 80%–99%: `"amber"`
 * - 100% or more: `"rose"`
 */
export function evaluateBudgetAlert(
  spentPaise: number,
  monthlyLimitPaise: number,
): BudgetAlertStatus {
  if (!Number.isFinite(monthlyLimitPaise) || monthlyLimitPaise <= 0) {
    return {
      percent: 0,
      rawPercent: 0,
      level: "neutral",
      isWarning: false,
      isOverBudget: false,
    };
  }

  const safeSpent = Number.isFinite(spentPaise) ? Math.max(0, spentPaise) : 0;
  const rawPercent = (safeSpent / monthlyLimitPaise) * 100;

  if (rawPercent >= 100) {
    return {
      percent: Math.max(100, Math.round(rawPercent)),
      rawPercent,
      level: "rose",
      isWarning: false,
      isOverBudget: true,
    };
  }

  if (rawPercent >= 80) {
    return {
      percent: Math.min(99, Math.max(80, Math.round(rawPercent))),
      rawPercent,
      level: "amber",
      isWarning: true,
      isOverBudget: false,
    };
  }

  return {
    percent: Math.min(79, Math.round(rawPercent)),
    rawPercent,
    level: "neutral",
    isWarning: false,
    isOverBudget: false,
  };
}
