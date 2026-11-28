/**
 * @file life-os-repository.ts
 * @description CRUD data access layer for the five new JARVIS v7 Life OS models:
 *              `LifeArea`, `WorkspaceProject`, `TaskSubtask`, `FinanceBudget`,
 *              and `RecurringCommitment`. Uses `getPrisma()` with injectable
 *              Prisma client support for database-free unit tests.
 *
 * @responsibilities
 * - Validate inputs via Zod schemas from `life-os-schemas.ts`.
 * - Manage CRUD operations for LifeArea, WorkspaceProject, TaskSubtask,
 *   FinanceBudget, and RecurringCommitment.
 * - Invalidate profile hot cache on structural mutations when running against live DB.
 *
 * @dependencies
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/task-repository.ts: parseTaskDueDate
 * - src/server/jarvis/life-os/life-os-schemas.ts: Zod input schemas
 *
 * @usedBy
 * - tests/jarvis-v7-m2.test.ts
 * - Future Life OS API routes and OpsAgent tools (Milestones 2–4)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import { parseTaskDueDate } from "../task-repository";
import {
  createLifeAreaSchema,
  createRecurringCommitmentSchema,
  createTaskSubtaskSchema,
  createWorkspaceProjectSchema,
  slugifyLifeAreaName,
  updateLifeAreaSchema,
  updateRecurringCommitmentSchema,
  updateTaskSubtaskSchema,
  updateWorkspaceProjectSchema,
  upsertFinanceBudgetSchema,
  type CreateLifeAreaInput,
  type CreateRecurringCommitmentInput,
  type CreateTaskSubtaskInput,
  type CreateWorkspaceProjectInput,
  type UpdateLifeAreaInput,
  type UpdateRecurringCommitmentInput,
  type UpdateTaskSubtaskInput,
  type UpdateWorkspaceProjectInput,
  type UpsertFinanceBudgetInput,
} from "./life-os-schemas";

export * from "./life-os-schemas";

export interface LifeAreaRecord {
  id: string;
  slug: string;
  name: string;
  icon: string;
  colorToken: string;
  description: string | null;
  sortOrder: number;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkspaceProjectRecord {
  id: string;
  title: string;
  summary: string | null;
  status: string;
  priority: string;
  targetDate: Date | null;
  areaId: string | null;
  goalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskSubtaskRecord {
  id: string;
  taskId: string;
  title: string;
  isCompleted: boolean;
  sortOrder: number;
  createdAt: Date;
}

export interface FinanceBudgetRecord {
  id: string;
  category: string;
  monthlyLimitPaise: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecurringCommitmentRecord {
  id: string;
  title: string;
  category: string;
  amountPaise: number;
  dayOfMonth: number;
  isActive: boolean;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LifeOsPrismaClient {
  lifeArea?: {
    findMany(args?: unknown): Promise<LifeAreaRecord[]>;
    findUnique(args: {
      where: { id?: string; slug?: string };
    }): Promise<LifeAreaRecord | null>;
    create(args: { data: unknown }): Promise<LifeAreaRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<LifeAreaRecord>;
    delete(args: { where: { id: string } }): Promise<LifeAreaRecord>;
  };
  workspaceProject?: {
    findMany(args?: unknown): Promise<WorkspaceProjectRecord[]>;
    findUnique(args: {
      where: { id: string };
    }): Promise<WorkspaceProjectRecord | null>;
    create(args: { data: unknown }): Promise<WorkspaceProjectRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<WorkspaceProjectRecord>;
    delete(args: { where: { id: string } }): Promise<WorkspaceProjectRecord>;
  };
  taskSubtask?: {
    findMany(args?: unknown): Promise<TaskSubtaskRecord[]>;
    findUnique(args: {
      where: { id: string };
    }): Promise<TaskSubtaskRecord | null>;
    create(args: { data: unknown }): Promise<TaskSubtaskRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<TaskSubtaskRecord>;
    delete(args: { where: { id: string } }): Promise<TaskSubtaskRecord>;
  };
  financeBudget?: {
    findMany(args?: unknown): Promise<FinanceBudgetRecord[]>;
    findUnique(args: {
      where: { id?: string; category?: string };
    }): Promise<FinanceBudgetRecord | null>;
    upsert(args: {
      where: { category: string };
      create: unknown;
      update: unknown;
    }): Promise<FinanceBudgetRecord>;
    delete(args: {
      where: { id?: string; category?: string };
    }): Promise<FinanceBudgetRecord>;
  };
  recurringCommitment?: {
    findMany(args?: unknown): Promise<RecurringCommitmentRecord[]>;
    findUnique(args: {
      where: { id: string };
    }): Promise<RecurringCommitmentRecord | null>;
    create(args: { data: unknown }): Promise<RecurringCommitmentRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<RecurringCommitmentRecord>;
    delete(args: { where: { id: string } }): Promise<RecurringCommitmentRecord>;
  };
}

function resolveClient(client?: LifeOsPrismaClient): LifeOsPrismaClient {
  return client ?? (getPrisma() as unknown as LifeOsPrismaClient);
}

async function invalidateHotCacheIfLive(client?: LifeOsPrismaClient) {
  if (!client) {
    await import("../hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }
}

// ============================================================================
// LifeArea CRUD
// ============================================================================

export async function listLifeAreas(
  options?: { includeArchived?: boolean },
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord[]> {
  const prisma = resolveClient(client);
  if (!prisma.lifeArea) return [];
  return prisma.lifeArea.findMany({
    ...(options?.includeArchived ? {} : { where: { isArchived: false } }),
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function getLifeAreaById(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const prisma = resolveClient(client);
  if (!prisma.lifeArea) return null;
  return prisma.lifeArea.findUnique({ where: { id: cleanId } });
}

export async function getLifeAreaBySlug(
  slug: string,
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;
  const prisma = resolveClient(client);
  if (!prisma.lifeArea) return null;
  return prisma.lifeArea.findUnique({ where: { slug: cleanSlug } });
}

export async function createLifeArea(
  input: CreateLifeAreaInput,
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord> {
  const parsed = createLifeAreaSchema.parse(input);
  const slug = parsed.slug || slugifyLifeAreaName(parsed.name);
  if (!slug) {
    throw new Error("Could not derive a valid slug from area name.");
  }

  const prisma = resolveClient(client);
  if (!prisma.lifeArea) {
    throw new Error("LifeArea storage is unavailable.");
  }

  const created = await prisma.lifeArea.create({
    data: {
      slug,
      name: parsed.name,
      icon: parsed.icon,
      colorToken: parsed.colorToken,
      description: parsed.description ?? null,
      sortOrder: parsed.sortOrder,
      isArchived: parsed.isArchived,
    },
  });
  await invalidateHotCacheIfLive(client);
  return created;
}

export async function updateLifeArea(
  id: string,
  input: UpdateLifeAreaInput,
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("LifeArea id is required.");
  const parsed = updateLifeAreaSchema.parse(input);

  const prisma = resolveClient(client);
  if (!prisma.lifeArea) {
    throw new Error("LifeArea storage is unavailable.");
  }

  const updated = await prisma.lifeArea.update({
    where: { id: cleanId },
    data: {
      ...parsed,
      ...(parsed.description !== undefined
        ? { description: parsed.description ?? null }
        : {}),
      updatedAt: new Date(),
    },
  });
  await invalidateHotCacheIfLive(client);
  return updated;
}

export async function deleteLifeArea(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<LifeAreaRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("LifeArea id is required.");
  const prisma = resolveClient(client);
  if (!prisma.lifeArea) {
    throw new Error("LifeArea storage is unavailable.");
  }

  const deleted = await prisma.lifeArea.delete({ where: { id: cleanId } });
  await invalidateHotCacheIfLive(client);
  return deleted;
}

// ============================================================================
// WorkspaceProject CRUD
// ============================================================================

export async function listWorkspaceProjects(
  options?: { status?: string; areaId?: string; goalId?: string },
  client?: LifeOsPrismaClient,
): Promise<WorkspaceProjectRecord[]> {
  const prisma = resolveClient(client);
  if (!prisma.workspaceProject) return [];

  const where: Record<string, unknown> = {};
  if (options?.status && options.status !== "all") {
    where.status = options.status;
  }
  if (options?.areaId) {
    where.areaId = options.areaId;
  }
  if (options?.goalId) {
    where.goalId = options.goalId;
  }

  return prisma.workspaceProject.findMany({
    where,
    orderBy: [{ createdAt: "desc" }],
  });
}

export async function getWorkspaceProjectById(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<WorkspaceProjectRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const prisma = resolveClient(client);
  if (!prisma.workspaceProject) return null;
  return prisma.workspaceProject.findUnique({ where: { id: cleanId } });
}

export async function createWorkspaceProject(
  input: CreateWorkspaceProjectInput,
  client?: LifeOsPrismaClient,
): Promise<WorkspaceProjectRecord> {
  const parsed = createWorkspaceProjectSchema.parse(input);
  const targetDate =
    parsed.targetDate === null
      ? null
      : (parseTaskDueDate(parsed.targetDate) ?? null);

  const prisma = resolveClient(client);
  if (!prisma.workspaceProject) {
    throw new Error("WorkspaceProject storage is unavailable.");
  }

  const created = await prisma.workspaceProject.create({
    data: {
      title: parsed.title,
      summary: parsed.summary ?? null,
      status: parsed.status,
      priority: parsed.priority,
      targetDate,
      areaId: parsed.areaId ?? null,
      goalId: parsed.goalId ?? null,
    },
  });
  await invalidateHotCacheIfLive(client);
  return created;
}

export async function updateWorkspaceProject(
  id: string,
  input: UpdateWorkspaceProjectInput,
  client?: LifeOsPrismaClient,
): Promise<WorkspaceProjectRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("WorkspaceProject id is required.");
  const parsed = updateWorkspaceProjectSchema.parse(input);

  const prisma = resolveClient(client);
  if (!prisma.workspaceProject) {
    throw new Error("WorkspaceProject storage is unavailable.");
  }

  const data: Record<string, unknown> = {
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.summary !== undefined
      ? { summary: parsed.summary ?? null }
      : {}),
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
    ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
    ...(parsed.areaId !== undefined ? { areaId: parsed.areaId ?? null } : {}),
    ...(parsed.goalId !== undefined ? { goalId: parsed.goalId ?? null } : {}),
    updatedAt: new Date(),
  };

  if (parsed.targetDate !== undefined) {
    data.targetDate =
      parsed.targetDate === null
        ? null
        : (parseTaskDueDate(parsed.targetDate) ?? null);
  }

  const updated = await prisma.workspaceProject.update({
    where: { id: cleanId },
    data,
  });
  await invalidateHotCacheIfLive(client);
  return updated;
}

export async function deleteWorkspaceProject(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<WorkspaceProjectRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("WorkspaceProject id is required.");
  const prisma = resolveClient(client);
  if (!prisma.workspaceProject) {
    throw new Error("WorkspaceProject storage is unavailable.");
  }

  const deleted = await prisma.workspaceProject.delete({
    where: { id: cleanId },
  });
  await invalidateHotCacheIfLive(client);
  return deleted;
}

// ============================================================================
// TaskSubtask CRUD
// ============================================================================

export async function listTaskSubtasks(
  taskId: string,
  client?: LifeOsPrismaClient,
): Promise<TaskSubtaskRecord[]> {
  const cleanTaskId = taskId.trim();
  if (!cleanTaskId) return [];
  const prisma = resolveClient(client);
  if (!prisma.taskSubtask) return [];
  return prisma.taskSubtask.findMany({
    where: { taskId: cleanTaskId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function createTaskSubtask(
  input: CreateTaskSubtaskInput,
  client?: LifeOsPrismaClient,
): Promise<TaskSubtaskRecord> {
  const parsed = createTaskSubtaskSchema.parse(input);
  const prisma = resolveClient(client);
  if (!prisma.taskSubtask) {
    throw new Error("TaskSubtask storage is unavailable.");
  }

  return prisma.taskSubtask.create({
    data: {
      taskId: parsed.taskId,
      title: parsed.title,
      isCompleted: parsed.isCompleted,
      sortOrder: parsed.sortOrder,
    },
  });
}

export async function updateTaskSubtask(
  id: string,
  input: UpdateTaskSubtaskInput,
  client?: LifeOsPrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("TaskSubtask id is required.");
  const parsed = updateTaskSubtaskSchema.parse(input);
  const prisma = resolveClient(client);
  if (!prisma.taskSubtask) {
    throw new Error("TaskSubtask storage is unavailable.");
  }

  return prisma.taskSubtask.update({
    where: { id: cleanId },
    data: parsed,
  });
}

export async function toggleTaskSubtask(
  id: string,
  isCompleted?: boolean,
  client?: LifeOsPrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("TaskSubtask id is required.");
  const prisma = resolveClient(client);
  if (!prisma.taskSubtask) {
    throw new Error("TaskSubtask storage is unavailable.");
  }

  let nextCompleted = isCompleted;
  if (nextCompleted === undefined) {
    const existing = await prisma.taskSubtask.findUnique({
      where: { id: cleanId },
    });
    if (!existing) {
      throw new Error("TaskSubtask not found.");
    }
    nextCompleted = !existing.isCompleted;
  }

  return prisma.taskSubtask.update({
    where: { id: cleanId },
    data: { isCompleted: nextCompleted },
  });
}

export async function deleteTaskSubtask(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("TaskSubtask id is required.");
  const prisma = resolveClient(client);
  if (!prisma.taskSubtask) {
    throw new Error("TaskSubtask storage is unavailable.");
  }

  return prisma.taskSubtask.delete({ where: { id: cleanId } });
}

// ============================================================================
// FinanceBudget CRUD
// ============================================================================

export async function listFinanceBudgets(
  options?: { activeOnly?: boolean },
  client?: LifeOsPrismaClient,
): Promise<FinanceBudgetRecord[]> {
  const prisma = resolveClient(client);
  if (!prisma.financeBudget) return [];
  return prisma.financeBudget.findMany({
    ...(options?.activeOnly ? { where: { isActive: true } } : {}),
    orderBy: [{ category: "asc" }],
  });
}

export async function upsertFinanceBudget(
  input: UpsertFinanceBudgetInput,
  client?: LifeOsPrismaClient,
): Promise<FinanceBudgetRecord> {
  const parsed = upsertFinanceBudgetSchema.parse(input);
  const prisma = resolveClient(client);
  if (!prisma.financeBudget) {
    throw new Error("FinanceBudget storage is unavailable.");
  }

  return prisma.financeBudget.upsert({
    where: { category: parsed.category },
    create: {
      category: parsed.category,
      monthlyLimitPaise: parsed.monthlyLimitPaise,
      isActive: parsed.isActive,
    },
    update: {
      monthlyLimitPaise: parsed.monthlyLimitPaise,
      isActive: parsed.isActive,
      updatedAt: new Date(),
    },
  });
}

export async function deleteFinanceBudget(
  where: { id: string } | { category: string },
  client?: LifeOsPrismaClient,
): Promise<FinanceBudgetRecord> {
  const prisma = resolveClient(client);
  if (!prisma.financeBudget) {
    throw new Error("FinanceBudget storage is unavailable.");
  }
  return prisma.financeBudget.delete({ where });
}

// ============================================================================
// RecurringCommitment CRUD
// ============================================================================

export async function listRecurringCommitments(
  options?: { activeOnly?: boolean },
  client?: LifeOsPrismaClient,
): Promise<RecurringCommitmentRecord[]> {
  const prisma = resolveClient(client);
  if (!prisma.recurringCommitment) return [];
  return prisma.recurringCommitment.findMany({
    ...(options?.activeOnly ? { where: { isActive: true } } : {}),
    orderBy: [{ dayOfMonth: "asc" }, { createdAt: "asc" }],
  });
}

export async function createRecurringCommitment(
  input: CreateRecurringCommitmentInput,
  client?: LifeOsPrismaClient,
): Promise<RecurringCommitmentRecord> {
  const parsed = createRecurringCommitmentSchema.parse(input);
  const prisma = resolveClient(client);
  if (!prisma.recurringCommitment) {
    throw new Error("RecurringCommitment storage is unavailable.");
  }

  return prisma.recurringCommitment.create({
    data: {
      title: parsed.title,
      category: parsed.category,
      amountPaise: parsed.amountPaise,
      dayOfMonth: parsed.dayOfMonth,
      isActive: parsed.isActive,
      note: parsed.note ?? null,
    },
  });
}

export async function updateRecurringCommitment(
  id: string,
  input: UpdateRecurringCommitmentInput,
  client?: LifeOsPrismaClient,
): Promise<RecurringCommitmentRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("RecurringCommitment id is required.");
  const parsed = updateRecurringCommitmentSchema.parse(input);
  const prisma = resolveClient(client);
  if (!prisma.recurringCommitment) {
    throw new Error("RecurringCommitment storage is unavailable.");
  }

  return prisma.recurringCommitment.update({
    where: { id: cleanId },
    data: {
      ...parsed,
      ...(parsed.note !== undefined ? { note: parsed.note ?? null } : {}),
      updatedAt: new Date(),
    },
  });
}

export async function deleteRecurringCommitment(
  id: string,
  client?: LifeOsPrismaClient,
): Promise<RecurringCommitmentRecord> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error("RecurringCommitment id is required.");
  const prisma = resolveClient(client);
  if (!prisma.recurringCommitment) {
    throw new Error("RecurringCommitment storage is unavailable.");
  }

  return prisma.recurringCommitment.delete({ where: { id: cleanId } });
}
