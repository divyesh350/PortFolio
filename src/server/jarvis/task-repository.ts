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

/**
 * Parses an optional ISO date or date-time string into a Date.
 * Plain YYYY-MM-DD dates anchor to 12:00 IST so Asia/Kolkata calendar dates never drift.
 */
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

export function parseTaskDueDate(
  input?: string | Date | null,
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

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const anchored = new Date(`${trimmed}T12:00:00+05:30`);
    if (Number.isNaN(anchored.getTime())) {
      throw new Error(`Invalid dueDate format: "${input}".`);
    }
    return anchored;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(
      `Invalid dueDate format: "${input}". Provide an ISO 8601 date or date-time string.`,
    );
  }
  return parsed;
}

export async function createTask(
  input: {
    title: string;
    description?: string;
    priority?: "low" | "medium" | "high" | "urgent";
    projectTag?: ProjectTag;
    dueDate?: Date;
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
