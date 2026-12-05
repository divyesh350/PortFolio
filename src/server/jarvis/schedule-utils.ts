/**
 * @file schedule-utils.ts
 * @description Pure, database-free helpers and types for evaluating ScheduleWindow
 *              weekdays and Asia/Kolkata clock times across both server and client UI.
 *
 * @responsibilities
 * - Parse "HH:MM" 24-hour clock strings into minutes since midnight.
 * - Normalize weekday names into canonical English weekdays.
 * - Check whether a ScheduleWindow is active or due within the last 15 minutes in Asia/Kolkata.
 *
 * @dependencies
 * - src/server/jarvis/categories.ts: WEEKDAYS
 *
 * @usedBy
 * - src/server/jarvis/profile-repository.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/components/admin/jarvis/metric-bars.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { WEEKDAYS, type Weekday } from "./categories";

export interface ScheduleWindowLike {
  weekdays: string[];
  startTime: string;
  endTime: string | null;
  isActive: boolean;
}

export interface ScheduleDispatchSlot {
  minutesSinceStart: number;
  wrappedFromPreviousDay: boolean;
}

/**
 * Parses an "HH:MM" 24-hour clock string into total minutes since midnight.
 */
export function parseClockTimeToMinutes(
  clock: string | null | undefined,
): number | null {
  if (!clock) return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clock.trim());
  if (!match?.[1] || !match[2]) return null;
  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  return hour * 60 + minute;
}

/**
 * Normalizes weekday inputs (e.g., "Mon", "monday", "WEDNESDAY") to canonical English weekday names.
 */
export function normalizeWeekdays(rawDays: string[]): Weekday[] {
  const normalized = new Set<Weekday>();
  for (const raw of rawDays) {
    const clean = raw.trim().toLowerCase();
    if (!clean) continue;
    const matched = WEEKDAYS.find(
      (day) =>
        day.toLowerCase() === clean ||
        day.toLowerCase().startsWith(clean.slice(0, 3)),
    );
    if (matched) {
      normalized.add(matched);
    }
  }
  return Array.from(normalized);
}

/**
 * Checks whether a ScheduleWindow is active on the given Asia/Kolkata weekday and minute.
 */
export function isScheduleWindowActiveAt(
  window: ScheduleWindowLike,
  weekday: string,
  totalMinutes: number,
  defaultWindowMinutes = 105,
): boolean {
  if (!window.isActive) return false;
  const canonicalDays = normalizeWeekdays(window.weekdays);
  if (!canonicalDays.includes(weekday as Weekday)) {
    return false;
  }

  const startMin = parseClockTimeToMinutes(window.startTime);
  if (startMin === null) return false;

  const explicitEnd = parseClockTimeToMinutes(window.endTime);
  const endMin =
    explicitEnd !== null && explicitEnd >= startMin
      ? explicitEnd
      : startMin + defaultWindowMinutes;

  return totalMinutes >= startMin && totalMinutes <= endMin;
}

/**
 * Checks whether a ScheduleWindow's start time fell within the last `windowMinutes` (default 15)
 * in Asia/Kolkata, including windows near 23:45-23:59 that wrap past midnight onto 00:00-00:14.
 */
export function getScheduleWindowDispatchSlot(
  window: ScheduleWindowLike,
  weekday: string,
  previousWeekday: string,
  totalMinutes: number,
  windowMinutes = 15,
): ScheduleDispatchSlot | null {
  if (!window.isActive) return null;
  const canonicalDays = normalizeWeekdays(window.weekdays);
  const startMin = parseClockTimeToMinutes(window.startTime);
  if (startMin === null) return null;

  const sameDayDiff = totalMinutes - startMin;
  if (
    canonicalDays.includes(weekday as Weekday) &&
    sameDayDiff >= 0 &&
    sameDayDiff < windowMinutes
  ) {
    return {
      minutesSinceStart: sameDayDiff,
      wrappedFromPreviousDay: false,
    };
  }

  if (totalMinutes < windowMinutes && startMin >= 1440 - windowMinutes) {
    const wrappedDiff = 1440 - startMin + totalMinutes;
    if (
      canonicalDays.includes(previousWeekday as Weekday) &&
      wrappedDiff >= 0 &&
      wrappedDiff < windowMinutes
    ) {
      return {
        minutesSinceStart: wrappedDiff,
        wrappedFromPreviousDay: true,
      };
    }
  }

  return null;
}

/**
 * Returns true if the given date's Asia/Kolkata weekday falls inside the window's weekdays.
 */
export function isTodayInScheduleWindow(
  window: Pick<ScheduleWindowLike, "weekdays" | "isActive">,
  date: Date = new Date(),
): boolean {
  if (!window.isActive) return false;
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
  }).format(date);
  return normalizeWeekdays(window.weekdays).includes(weekday as Weekday);
}
