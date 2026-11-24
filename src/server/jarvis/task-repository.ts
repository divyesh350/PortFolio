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
 * - src/server/jarvis/life-targets.ts: ProjectTag types
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/server/db/prisma";
import type { ProjectTag } from "./life-targets";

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

export async function createTask(input: {
  title: string;
  description?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  projectTag?: ProjectTag;
  dueDate?: Date;
}): Promise<TaskRecord> {
  const cleanTitle = input.title.trim();
  if (!cleanTitle) {
    throw new Error("Task title cannot be empty.");
  }

  const prisma = getPrisma();
  return prisma.jarvisTask.create({
    data: {
      title: cleanTitle,
      description: input.description?.trim() || null,
      priority: input.priority || "medium",
      projectTag: input.projectTag || "personal",
      dueDate: input.dueDate || null,
      status: "pending",
    },
  });
}

export async function completeTask(id: string): Promise<TaskRecord> {
  const prisma = getPrisma();
  return prisma.jarvisTask.update({
    where: { id },
    data: { status: "completed" },
  });
}

export async function completeTaskByTitle(
  query: string,
): Promise<{ completed: boolean; task?: TaskRecord; message: string }> {
  const cleanQuery = query.trim();
  const prisma = getPrisma();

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

  return {
    completed: true,
    task: updated,
    message: `Completed task: "${updated.title}"`,
  };
}

export async function listTasks(options?: {
  status?: string;
  projectTag?: string;
  take?: number;
}): Promise<TaskRecord[]> {
  const prisma = getPrisma();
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

export async function getTodayTasksSummary(): Promise<TodayTasksSummary> {
  const prisma = getPrisma();
  const tasks = await prisma.jarvisTask.findMany({
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: 30,
  });

  const pendingCount = tasks.filter((t) => t.status === "pending").length;
  const completedCount = tasks.filter((t) => t.status === "completed").length;

  return { pendingCount, completedCount, tasks };
}
