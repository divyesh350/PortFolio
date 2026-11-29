/**
 * @file task-repository.ts
 * @description Data access layer for JARVIS tasks, filtering by project tags (career,
 *              mezudion, fresh-pallet, personal) and execution status.
 *
 * @responsibilities
 * - Create new tasks with projectTag categorization and priority.
 * - Mark tasks as completed by ID or fuzzy title match.
 * - List active or completed tasks filtered by tag.
 * - Provide summary counts for the command center UI.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/categories.ts: ProjectTag types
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

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/server/db/prisma";
import type { ProjectTag } from "./categories";

export interface TaskRecord {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  projectTag: string;
  dueDate: Date | null;
  workspaceProjectId?: string | null;
  goalId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskPrismaClient {
  jarvisTask: {
    create(args: { data: unknown }): Promise<TaskRecord>;
    update(args: { where: { id: string }; data: unknown }): Promise<TaskRecord>;
    findFirst(args: unknown): Promise<TaskRecord | null>;
    findMany(args?: unknown): Promise<TaskRecord[]>;
  };
}

const MONTH_NAME_TO_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const WEEKDAY_NAME_PATTERN =
  "mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const WEEKDAY_PREFIX_PATTERN = `(?:(?:${WEEKDAY_NAME_PATTERN})\\s*,?\\s+)?`;
const WEEKDAY_SUFFIX_PATTERN = `(?:\\s*,?\\s*(?:${WEEKDAY_NAME_PATTERN}))?`;
const DAY_MONTH_RE = new RegExp(
  `^${WEEKDAY_PREFIX_PATTERN}(\\d{1,2})(?:st|nd|rd|th)?\\s+([a-z]+)(?:\\s*,?\\s*(\\d{4}))?${WEEKDAY_SUFFIX_PATTERN}$`,
  "i",
);
const MONTH_DAY_RE = new RegExp(
  `^${WEEKDAY_PREFIX_PATTERN}([a-z]+)\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?${WEEKDAY_SUFFIX_PATTERN}$`,
  "i",
);
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function getIstTodayParts(referenceNow = new Date()): {
  year: number;
  month: number;
  day: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(referenceNow);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  return { year, month, day };
}

function resolveNaturalMonthDay(
  trimmed: string,
  referenceNow = new Date(),
): Date | null {
  let dayStr: string | undefined;
  let monthName: string | undefined;
  let yearStr: string | undefined;

  const dmMatch = trimmed.match(DAY_MONTH_RE);
  if (dmMatch) {
    dayStr = dmMatch[1];
    monthName = dmMatch[2];
    yearStr = dmMatch[3];
  } else {
    const mdMatch = trimmed.match(MONTH_DAY_RE);
    if (mdMatch) {
      monthName = mdMatch[1];
      dayStr = mdMatch[2];
      yearStr = mdMatch[3];
    }
  }

  if (!dayStr || !monthName) return null;

  const month = MONTH_NAME_TO_INDEX[monthName.toLowerCase()];
  if (!month) return null;

  const day = Number.parseInt(dayStr, 10);
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new Error(`Invalid dueDate format: "${trimmed}".`);
  }

  let year: number;
  if (yearStr) {
    year = Number.parseInt(yearStr, 10);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid dueDate calendar date: "${trimmed}".`);
    }
  } else {
    if (!isValidCalendarDate(2024, month, day)) {
      throw new Error(`Invalid dueDate calendar date: "${trimmed}".`);
    }
    const today = getIstTodayParts(referenceNow);
    year = today.year;
    if (month < today.month || (month === today.month && day < today.day)) {
      year += 1;
    }
    while (!isValidCalendarDate(year, month, day)) {
      year += 1;
    }
  }

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return new Date(`${year}-${mm}-${dd}T12:00:00+05:30`);
}

/**
 * Formats a task due date for operator context in Asia/Kolkata (calendar day).
 */
export function formatTaskDueDateIst(
  value: Date | string | null | undefined,
): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

/**
 * Parses an optional ISO date/date-time string or natural calendar deadline
 * (e.g. "30 Nov", "30 nov Monday", "November 30", "Monday, November 30") into a Date.
 * Calendar-only dates anchor to 12:00 IST so Asia/Kolkata calendar dates never drift.
 */
export function parseTaskDueDate(
  input?: string | Date | null,
  referenceNow = new Date(),
): Date | undefined {
  if (input === undefined || input === null) return undefined;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new Error("Invalid Date object provided for task dueDate.");
    }
    return input;
  }

  const trimmed = input.trim();
  if (!trimmed) return undefined;

  const isoDateMatch = trimmed.match(ISO_DATE_ONLY_RE);
  if (isoDateMatch) {
    const year = Number.parseInt(isoDateMatch[1]!, 10);
    const month = Number.parseInt(isoDateMatch[2]!, 10);
    const day = Number.parseInt(isoDateMatch[3]!, 10);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid dueDate format: "${input}".`);
    }
    const anchored = new Date(`${trimmed}T12:00:00+05:30`);
    if (Number.isNaN(anchored.getTime())) {
      throw new Error(`Invalid dueDate format: "${input}".`);
    }
    return anchored;
  }

  const isoDtMatch = trimmed.match(ISO_DATETIME_RE);
  if (isoDtMatch) {
    const year = Number.parseInt(isoDtMatch[1]!, 10);
    const month = Number.parseInt(isoDtMatch[2]!, 10);
    const day = Number.parseInt(isoDtMatch[3]!, 10);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid dueDate format: "${input}".`);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid dueDate format: "${input}".`);
    }
    return parsed;
  }

  const natural = resolveNaturalMonthDay(trimmed, referenceNow);
  if (natural) {
    return natural;
  }

  throw new Error(
    `Invalid dueDate format: "${input}". Provide an ISO 8601 date or date-time string, or a calendar date like "30 Nov".`,
  );
}

export async function createTask(
  input: {
    title: string;
    description?: string;
    priority?: "low" | "medium" | "high" | "urgent";
    projectTag?: ProjectTag;
    dueDate?: Date;
    workspaceProjectId?: string | null;
    goalId?: string | null;
  },
  client?: TaskPrismaClient,
): Promise<TaskRecord> {
  const cleanTitle = input.title.trim();
  if (!cleanTitle) {
    throw new Error("Task title cannot be empty.");
  }

  const prisma = client ?? (getPrisma() as unknown as TaskPrismaClient);
  const created = await prisma.jarvisTask.create({
    data: {
      title: cleanTitle,
      description: input.description?.trim() || null,
      priority: input.priority || "medium",
      projectTag: input.projectTag || "personal",
      dueDate: input.dueDate || null,
      status: "pending",
      ...(input.workspaceProjectId !== undefined
        ? { workspaceProjectId: input.workspaceProjectId }
        : {}),
      ...(input.goalId !== undefined ? { goalId: input.goalId } : {}),
    },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return created;
}

export async function completeTask(
  id: string,
  client?: TaskPrismaClient,
): Promise<TaskRecord> {
  const prisma = client ?? (getPrisma() as unknown as TaskPrismaClient);
  const updated = await prisma.jarvisTask.update({
    where: { id },
    data: { status: "completed" },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return updated;
}

export async function completeTaskByTitle(
  query: string,
  client?: TaskPrismaClient,
): Promise<{ completed: boolean; task?: TaskRecord; message: string }> {
  const cleanQuery = query.trim();
  const prisma = client ?? (getPrisma() as unknown as TaskPrismaClient);

  const match = await prisma.jarvisTask.findFirst({
    where: {
      status: "pending",
      title: { contains: cleanQuery, mode: "insensitive" },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!match) {
    return {
      completed: false,
      message: `No pending task found matching "${cleanQuery}".`,
    };
  }

  const updated = await prisma.jarvisTask.update({
    where: { id: match.id },
    data: { status: "completed" },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return {
    completed: true,
    task: updated,
    message: `Completed task: "${updated.title}"`,
  };
}

export async function listTasks(
  options?: {
    status?: string;
    projectTag?: string;
    take?: number;
  },
  client?: TaskPrismaClient,
): Promise<TaskRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as TaskPrismaClient);
  const where: Prisma.JarvisTaskWhereInput = {};

  if (options?.status && options.status !== "all") {
    where.status = options.status;
  }
  if (options?.projectTag && options.projectTag !== "all") {
    where.projectTag = options.projectTag;
  }

  return prisma.jarvisTask.findMany({
    where,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: options?.take ?? 50,
  });
}

export interface TodayTasksSummary {
  pendingCount: number;
  completedCount: number;
  tasks: TaskRecord[];
}

export async function getTodayTasksSummary(
  client?: TaskPrismaClient,
): Promise<TodayTasksSummary> {
  const prisma = client ?? (getPrisma() as unknown as TaskPrismaClient);
  const tasks = await prisma.jarvisTask.findMany({
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: 30,
  });

  const pendingCount = tasks.filter((t) => t.status === "pending").length;
  const completedCount = tasks.filter((t) => t.status === "completed").length;

  return { pendingCount, completedCount, tasks };
}
