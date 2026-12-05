/**
 * @file life-os-service.ts
 * @description Server-side Life OS read models (nested goal trees with progress rollup
 *              and drift detection, hydrated projects, tasks/subtasks) and validated
 *              CRUD mutations for JARVIS v7 Milestone 2.
 *
 * @responsibilities
 * - Build nested LifeGoal tree with `computeGoalProgressPct` and `daysSinceLastActivity` rollups.
 * - Enforce `kind: "custom"` on newly created Life OS goals and reject parent/descendant cycles.
 * - Hydrate WorkspaceProjects with task counts and `computeProjectProgressPct`.
 * - Manage JarvisTask + TaskSubtask CRUD while keeping legacy `"pending"` DB rows untouched
 *   on unrelated edits and normalizing `"pending"` -> `"todo"` on read/write aliases.
 * - Support injectable Prisma clients for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/task-repository.ts: parseTaskDueDate
 * - src/server/jarvis/life-os/life-os-repository.ts: LifeArea/WorkspaceProject/TaskSubtask CRUD
 * - src/server/jarvis/life-os/progress-engine.ts: Rollup & drift calculation
 * - src/server/jarvis/life-os/life-os-schemas.ts: Zod schemas & domain enums
 *
 * @usedBy
 * - src/app/api/admin/life-os/*
 * - tests/jarvis-v7-m2.test.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import { parseTaskDueDate } from "../task-repository";
import {
  createTaskSubtask,
  createWorkspaceProject,
  deleteTaskSubtask,
  deleteWorkspaceProject,
  getLifeAreaById,
  getWorkspaceProjectById,
  listLifeAreas,
  listWorkspaceProjects,
  updateTaskSubtask,
  updateWorkspaceProject,
  type LifeAreaRecord,
  type LifeOsPrismaClient,
  type TaskSubtaskRecord,
  type WorkspaceProjectRecord,
} from "./life-os-repository";
import {
  createLifeGoalSchema,
  createTaskSubtaskSchema,
  createWorkspaceProjectSchema,
  createWorkspaceTaskSchema,
  updateLifeGoalSchema,
  updateTaskSubtaskSchema,
  updateWorkspaceProjectSchema,
  updateWorkspaceTaskSchema,
  type CreateLifeGoalInput,
  type CreateWorkspaceProjectInput,
  type CreateWorkspaceTaskInput,
  type GoalHorizon,
  type GoalStatus,
  type GoalType,
  type NormalizedTaskStatus,
  type UpdateLifeGoalInput,
  type UpdateWorkspaceProjectInput,
  type UpdateWorkspaceTaskInput,
} from "./life-os-schemas";
import {
  computeGoalProgressPct,
  computeProjectProgressPct,
  daysSinceLastActivity,
  normalizeTaskStatus,
  type ProgressGoalInput,
} from "./progress-engine";
import { computeDerivedGoalProgress } from "../state-selectors";

export class LifeOsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = "LifeOsError";
  }
}

export interface LifeOsGoalRow {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  unit: string | null;
  note: string | null;
  horizon: string;
  goalType: string;
  status: string;
  targetDate: Date | null;
  areaId: string | null;
  parentGoalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LifeOsTaskRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  projectTag: string;
  dueDate: Date | null;
  estimatedMinutes: number | null;
  workspaceProjectId: string | null;
  goalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LifeOsHabitRow {
  id: string;
  name: string;
  cadence: string;
  targetDays: number;
  targetPerWeek: number;
  areaId: string | null;
  goalId: string | null;
  isActive: boolean;
}

export interface LifeOsHabitLogRow {
  habitName: string;
  logDate: Date;
  date: Date;
  completed: boolean;
}

export interface LifeOsFinanceEntryRow {
  type: string;
  amount: number;
  amountPaise: number;
  date: Date;
  voidedAt: Date | null;
}

export interface LifeOsServicePrismaClient extends LifeOsPrismaClient {
  lifeGoal?: {
    findMany(args?: unknown): Promise<LifeOsGoalRow[]>;
    findUnique(args: { where: { id: string } }): Promise<LifeOsGoalRow | null>;
    create(args: { data: unknown }): Promise<LifeOsGoalRow>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<LifeOsGoalRow>;
    delete(args: { where: { id: string } }): Promise<LifeOsGoalRow>;
  };
  jarvisTask?: {
    findMany(args?: unknown): Promise<LifeOsTaskRow[]>;
    findUnique(args: { where: { id: string } }): Promise<LifeOsTaskRow | null>;
    create(args: { data: unknown }): Promise<LifeOsTaskRow>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<LifeOsTaskRow>;
    delete(args: { where: { id: string } }): Promise<LifeOsTaskRow>;
  };
  habitDefinition?: {
    findMany(args?: unknown): Promise<LifeOsHabitRow[]>;
  };
  habitLog?: {
    findMany(args?: unknown): Promise<LifeOsHabitLogRow[]>;
  };
  financeEntry?: {
    findMany(args?: unknown): Promise<LifeOsFinanceEntryRow[]>;
  };
}

export interface HydratedGoalArea {
  id: string;
  slug: string;
  name: string;
  icon: string;
  colorToken: string;
}

export interface HydratedGoalProjectChip {
  id: string;
  title: string;
  status: string;
  priority: string;
  targetDate: Date | null;
  areaId: string | null;
  progressPct: number;
  taskCount: number;
  completedTaskCount: number;
}

export interface HydratedGoalTaskSummary {
  id: string;
  title: string;
  status: NormalizedTaskStatus;
  priority: string;
  dueDate: Date | null;
  estimatedMinutes: number | null;
  subtaskCount: number;
  completedSubtaskCount: number;
}

export interface HydratedGoalHabitSummary {
  id: string;
  name: string;
  cadence: string;
  targetPerWeek: number;
}

export interface HydratedGoalNode {
  id: string;
  title: string;
  kind: string;
  horizon: GoalHorizon | string;
  goalType: GoalType | string;
  status: GoalStatus | string;
  target: number | null;
  current: number | null;
  unit: string | null;
  note: string | null;
  targetDate: Date | null;
  areaId: string | null;
  area: HydratedGoalArea | null;
  parentGoalId: string | null;
  parentGoalTitle: string | null;
  progressPct: number;
  driftDays: number | null;
  projects: HydratedGoalProjectChip[];
  directTasks: HydratedGoalTaskSummary[];
  habits: HydratedGoalHabitSummary[];
  childGoals: HydratedGoalNode[];
  createdAt: Date;
  updatedAt: Date;
}

export interface HydratedGoalSummary {
  id: string;
  title: string;
  kind: string;
  horizon: string;
  goalType: string;
  status: string;
  target: number | null;
  current: number | null;
  unit: string | null;
  targetDate: Date | null;
  areaId: string | null;
  area: HydratedGoalArea | null;
  parentGoalId: string | null;
  parentGoalTitle: string | null;
  progressPct: number;
  driftDays: number | null;
}

export interface HydratedWorkspaceProject extends WorkspaceProjectRecord {
  area: HydratedGoalArea | null;
  goal: {
    id: string;
    title: string;
    horizon: string;
    goalType: string;
  } | null;
  progressPct: number;
  taskCount: number;
  completedTaskCount: number;
  driftDays: number | null;
}

export interface HydratedWorkspaceTask extends Omit<LifeOsTaskRow, "status"> {
  status: NormalizedTaskStatus;
  storedStatus: string;
  subtasks: TaskSubtaskRecord[];
  subtaskCount: number;
  completedSubtaskCount: number;
  project: {
    id: string;
    title: string;
    areaId: string | null;
    area: HydratedGoalArea | null;
  } | null;
  goal: {
    id: string;
    title: string;
    horizon: string;
    goalType: string;
  } | null;
}

function resolveServiceClient(
  client?: LifeOsServicePrismaClient,
): LifeOsServicePrismaClient {
  return client ?? (getPrisma() as unknown as LifeOsServicePrismaClient);
}

async function invalidateHotCacheIfLive(client?: LifeOsServicePrismaClient) {
  if (!client) {
    await import("../hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }
}

function toAreaSummary(
  area: LifeAreaRecord | undefined,
): HydratedGoalArea | null {
  if (!area) return null;
  return {
    id: area.id,
    slug: area.slug,
    name: area.name,
    icon: area.icon,
    colorToken: area.colorToken,
  };
}

/**
 * Returns true if setting `goalId.parentGoalId = proposedParentId` would create a self-link or cycle.
 */
export function wouldCreateGoalCycle(
  goalId: string,
  proposedParentId: string | null | undefined,
  goals: ReadonlyArray<{ id: string; parentGoalId: string | null }>,
): boolean {
  if (!proposedParentId) return false;
  if (proposedParentId === goalId) return true;

  const parentById = new Map(goals.map((g) => [g.id, g.parentGoalId]));
  const visited = new Set<string>([goalId]);
  let cursor: string | null | undefined = proposedParentId;

  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = parentById.get(cursor) ?? null;
  }

  return false;
}

async function assertValidAreaId(
  areaId: string | null | undefined,
  client: LifeOsServicePrismaClient,
) {
  if (!areaId) return;
  const area = await getLifeAreaById(areaId, client);
  if (!area) {
    throw new LifeOsError(
      "Selected Life Area does not exist.",
      400,
      "INVALID_AREA",
    );
  }
}

async function assertValidProjectId(
  projectId: string | null | undefined,
  client: LifeOsServicePrismaClient,
) {
  if (!projectId) return;
  const project = await getWorkspaceProjectById(projectId, client);
  if (!project) {
    throw new LifeOsError(
      "Selected Workspace Project does not exist.",
      400,
      "INVALID_PROJECT",
    );
  }
}

async function assertValidGoalId(
  goalId: string | null | undefined,
  client: LifeOsServicePrismaClient,
) {
  if (!goalId) return;
  if (!client.lifeGoal) {
    throw new LifeOsError(
      "LifeGoal storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }
  const goal = await client.lifeGoal.findUnique({ where: { id: goalId } });
  if (!goal) {
    throw new LifeOsError("Selected Goal does not exist.", 400, "INVALID_GOAL");
  }
}

function hydrateTaskRow(
  task: LifeOsTaskRow,
  subtasks: TaskSubtaskRecord[],
  projectById: Map<string, WorkspaceProjectRecord>,
  areaById: Map<string, LifeAreaRecord>,
  goalById: Map<string, LifeOsGoalRow>,
): HydratedWorkspaceTask {
  const sortedSubtasks = [...subtasks].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
  const proj = task.workspaceProjectId
    ? projectById.get(task.workspaceProjectId)
    : undefined;
  const goal = task.goalId ? goalById.get(task.goalId) : undefined;

  return {
    ...task,
    status: normalizeTaskStatus(task.status),
    storedStatus: task.status,
    subtasks: sortedSubtasks,
    subtaskCount: sortedSubtasks.length,
    completedSubtaskCount: sortedSubtasks.filter((s) => s.isCompleted).length,
    project: proj
      ? {
          id: proj.id,
          title: proj.title,
          areaId: proj.areaId,
          area: proj.areaId ? toAreaSummary(areaById.get(proj.areaId)) : null,
        }
      : null,
    goal: goal
      ? {
          id: goal.id,
          title: goal.title,
          horizon: goal.horizon,
          goalType: goal.goalType,
        }
      : null,
  };
}

// ============================================================================
// Goals Read Tree & CRUD
// ============================================================================

export async function getLifeOsGoalById(
  id: string,
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsGoalRow | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const prisma = resolveServiceClient(client);
  if (!prisma.lifeGoal) return null;
  return prisma.lifeGoal.findUnique({ where: { id: cleanId } });
}

/**
 * Returns a flat array of all LifeGoal rows for tool resolution by title.
 * Wraps listGoalsTree to avoid duplicating DB logic.
 */
export async function listLifeOsGoals(
  options?: { horizon?: string | null; areaId?: string | null },
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsGoalRow[]> {
  const prisma = resolveServiceClient(client);
  if (!prisma.lifeGoal) return [];
  return prisma.lifeGoal.findMany({ orderBy: [{ createdAt: "asc" }] });
}

export async function listGoalsTree(
  options?: {
    horizon?: string | null;
    areaId?: string | null;
    now?: Date;
  },
  client?: LifeOsServicePrismaClient,
): Promise<{
  goals: HydratedGoalNode[];
  flatGoals: HydratedGoalSummary[];
  areas: LifeAreaRecord[];
}> {
  const prisma = resolveServiceClient(client);
  const now = options?.now ?? new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);

  const [
    rawGoals,
    areas,
    projects,
    tasks,
    subtasks,
    habits,
    recentHabitLogs,
    loanEntries,
  ] = await Promise.all([
    prisma.lifeGoal
      ? prisma.lifeGoal.findMany({ orderBy: [{ createdAt: "asc" }] })
      : Promise.resolve([]),
    listLifeAreas({ includeArchived: false }, prisma),
    listWorkspaceProjects({}, prisma),
    prisma.jarvisTask
      ? prisma.jarvisTask.findMany({ orderBy: [{ createdAt: "desc" }] })
      : Promise.resolve([]),
    prisma.taskSubtask
      ? prisma.taskSubtask.findMany({
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        })
      : Promise.resolve([]),
    prisma.habitDefinition
      ? prisma.habitDefinition.findMany({ where: { isActive: true } })
      : Promise.resolve([]),
    prisma.habitLog
      ? prisma.habitLog.findMany({
          where: { completed: true, logDate: { gte: thirtyDaysAgo } },
        })
      : Promise.resolve([]),
    prisma.financeEntry
      ? prisma.financeEntry.findMany({
          where: { type: "loan_payment", voidedAt: null },
        })
      : Promise.resolve([]),
  ]);

  const areaById = new Map(areas.map((a) => [a.id, a]));
  const goalById = new Map(rawGoals.map((g) => [g.id, g]));

  const subtasksByTaskId = new Map<string, TaskSubtaskRecord[]>();
  for (const sub of subtasks) {
    const bucket = subtasksByTaskId.get(sub.taskId) ?? [];
    bucket.push(sub);
    subtasksByTaskId.set(sub.taskId, bucket);
  }

  const tasksByProjectId = new Map<string, LifeOsTaskRow[]>();
  for (const task of tasks) {
    if (!task.workspaceProjectId) continue;
    const bucket = tasksByProjectId.get(task.workspaceProjectId) ?? [];
    bucket.push(task);
    tasksByProjectId.set(task.workspaceProjectId, bucket);
  }

  const projectsByGoalId = new Map<string, WorkspaceProjectRecord[]>();
  for (const proj of projects) {
    if (!proj.goalId) continue;
    const bucket = projectsByGoalId.get(proj.goalId) ?? [];
    bucket.push(proj);
    projectsByGoalId.set(proj.goalId, bucket);
  }

  const projectProgressById = new Map<string, HydratedGoalProjectChip>();
  for (const proj of projects) {
    const projTasks = tasksByProjectId.get(proj.id) ?? [];
    const progressTasks = projTasks.map((t) => ({
      status: t.status,
      subtasks: subtasksByTaskId.get(t.id) ?? [],
    }));
    const completedTaskCount = projTasks.filter(
      (t) => normalizeTaskStatus(t.status) === "completed",
    ).length;

    projectProgressById.set(proj.id, {
      id: proj.id,
      title: proj.title,
      status: proj.status,
      priority: proj.priority,
      targetDate: proj.targetDate,
      areaId: proj.areaId,
      progressPct: computeProjectProgressPct(progressTasks),
      taskCount: projTasks.length,
      completedTaskCount,
    });
  }

  const directTasksByGoalId = new Map<string, LifeOsTaskRow[]>();
  for (const task of tasks) {
    if (!task.goalId) continue;
    // Avoid double-counting tasks that already belong to a project under the same goal.
    const linkedProj = task.workspaceProjectId
      ? projects.find((p) => p.id === task.workspaceProjectId)
      : undefined;
    if (linkedProj && linkedProj.goalId === task.goalId) {
      continue;
    }
    const bucket = directTasksByGoalId.get(task.goalId) ?? [];
    bucket.push(task);
    directTasksByGoalId.set(task.goalId, bucket);
  }

  const habitsByGoalId = new Map<string, LifeOsHabitRow[]>();
  for (const h of habits) {
    if (!h.isActive || !h.goalId) continue;
    const bucket = habitsByGoalId.get(h.goalId) ?? [];
    bucket.push(h);
    habitsByGoalId.set(h.goalId, bucket);
  }

  const habitLogTimestampsByName = new Map<string, Date[]>();
  const habitLogs30dCountByName = new Map<string, number>();
  for (const log of recentHabitLogs) {
    if (!log.completed) continue;
    const logTime = (log.date ?? log.logDate).getTime();
    if (logTime >= thirtyDaysAgo.getTime()) {
      habitLogs30dCountByName.set(
        log.habitName,
        (habitLogs30dCountByName.get(log.habitName) ?? 0) + 1,
      );
    }
    const bucket = habitLogTimestampsByName.get(log.habitName) ?? [];
    bucket.push(log.date ?? log.logDate);
    habitLogTimestampsByName.set(log.habitName, bucket);
  }

  const liveLoanEntries = loanEntries.filter(
    (e) => e.type === "loan_payment" && e.voidedAt == null,
  );
  const loanPaidRupees =
    liveLoanEntries.reduce(
      (sum, entry) =>
        sum + (entry.amountPaise || Math.round(entry.amount * 100)),
      0,
    ) / 100;
  const loanDates = liveLoanEntries.map((e) => e.date);

  const childrenByParentId = new Map<string | null, LifeOsGoalRow[]>();
  for (const goal of rawGoals) {
    const parentKey =
      goal.parentGoalId && goalById.has(goal.parentGoalId)
        ? goal.parentGoalId
        : null;
    const bucket = childrenByParentId.get(parentKey) ?? [];
    bucket.push(goal);
    childrenByParentId.set(parentKey, bucket);
  }

  const buildProgressInput = (
    goal: LifeOsGoalRow,
    visited: Set<string>,
  ): ProgressGoalInput => {
    const nextVisited = new Set(visited);
    nextVisited.add(goal.id);

    const linkedProjects = projectsByGoalId.get(goal.id) ?? [];
    const directTasks = directTasksByGoalId.get(goal.id) ?? [];
    const linkedHabits = habitsByGoalId.get(goal.id) ?? [];
    const children = (childrenByParentId.get(goal.id) ?? []).filter(
      (c) => !nextVisited.has(c.id),
    );

    let habitAdherencePct: number | null = null;
    if (linkedHabits.length > 0) {
      const rates = linkedHabits.map((h) => {
        const weeklyTarget = Math.max(1, h.targetPerWeek || h.targetDays || 7);
        const expected30d = Math.max(1, (weeklyTarget / 7) * 30);
        const completed30d = habitLogs30dCountByName.get(h.name) ?? 0;
        return Math.min(100, (completed30d / expected30d) * 100);
      });
      habitAdherencePct = rates.reduce((sum, r) => sum + r, 0) / rates.length;
    }

    const isCanonicalLoan = goal.kind === "loan_principal";
    const derivedLoan = isCanonicalLoan
      ? computeDerivedGoalProgress({
          kind: goal.kind,
          status: goal.status,
          target: goal.target,
          current: goal.current,
          financialMode: "debt",
          loanTotalPaidRupees: loanPaidRupees,
        })
      : null;
    const effectiveCurrent = derivedLoan
      ? derivedLoan.effectiveCurrent
      : goal.current;

    return {
      id: goal.id,
      goalType: goal.goalType,
      kind: goal.kind,
      target: goal.target,
      current: effectiveCurrent,
      financialMode: isCanonicalLoan ? "debt" : undefined,
      habitAdherencePct,
      projectPercents: linkedProjects.map(
        (p) => projectProgressById.get(p.id)?.progressPct ?? 0,
      ),
      directTasks: directTasks.map((t) => ({
        status: t.status,
        subtasks: subtasksByTaskId.get(t.id) ?? [],
      })),
      childGoals: children.map((child) =>
        buildProgressInput(child, nextVisited),
      ),
    };
  };

  const collectActivityTimestamps = (
    goal: LifeOsGoalRow,
    visited: Set<string>,
  ): Date[] => {
    const nextVisited = new Set(visited);
    nextVisited.add(goal.id);

    const timestamps: Date[] = [];

    for (const task of directTasksByGoalId.get(goal.id) ?? []) {
      if (normalizeTaskStatus(task.status) === "completed") {
        timestamps.push(task.updatedAt);
      }
    }

    for (const proj of projectsByGoalId.get(goal.id) ?? []) {
      for (const task of tasksByProjectId.get(proj.id) ?? []) {
        if (normalizeTaskStatus(task.status) === "completed") {
          timestamps.push(task.updatedAt);
        }
      }
    }

    for (const habit of habitsByGoalId.get(goal.id) ?? []) {
      timestamps.push(...(habitLogTimestampsByName.get(habit.name) ?? []));
    }

    if (goal.kind === "loan_principal" || goal.kind === "monthly_loan_target") {
      timestamps.push(...loanDates);
    }

    for (const child of childrenByParentId.get(goal.id) ?? []) {
      if (!nextVisited.has(child.id)) {
        timestamps.push(...collectActivityTimestamps(child, nextVisited));
      }
    }

    return timestamps;
  };

  const buildNode = (
    goal: LifeOsGoalRow,
    visited: Set<string>,
  ): HydratedGoalNode => {
    const nextVisited = new Set(visited);
    nextVisited.add(goal.id);

    const progressInput = buildProgressInput(goal, new Set());
    const progressPct = computeGoalProgressPct(progressInput);
    const driftDays = daysSinceLastActivity(
      collectActivityTimestamps(goal, new Set()),
      now,
    );

    const linkedProjects = (projectsByGoalId.get(goal.id) ?? []).map((p) =>
      projectProgressById.get(p.id)!,
    );
    const directTasks = (directTasksByGoalId.get(goal.id) ?? []).map((t) => {
      const subs = subtasksByTaskId.get(t.id) ?? [];
      return {
        id: t.id,
        title: t.title,
        status: normalizeTaskStatus(t.status),
        priority: t.priority,
        dueDate: t.dueDate,
        estimatedMinutes: t.estimatedMinutes,
        subtaskCount: subs.length,
        completedSubtaskCount: subs.filter((s) => s.isCompleted).length,
      };
    });
    const linkedHabits = (habitsByGoalId.get(goal.id) ?? []).map((h) => ({
      id: h.id,
      name: h.name,
      cadence: h.cadence,
      targetPerWeek: h.targetPerWeek || h.targetDays,
    }));
    const childNodes = (childrenByParentId.get(goal.id) ?? [])
      .filter((c) => !nextVisited.has(c.id))
      .map((c) => buildNode(c, nextVisited));

    const parentRow = goal.parentGoalId
      ? goalById.get(goal.parentGoalId)
      : undefined;

    return {
      id: goal.id,
      title: goal.title,
      kind: goal.kind,
      horizon: goal.horizon,
      goalType: goal.goalType,
      status: goal.status,
      target: goal.target,
      current:
        goal.kind === "loan_principal" && progressInput.current !== undefined
          ? progressInput.current
          : goal.current,
      unit: goal.unit,
      note: goal.note,
      targetDate: goal.targetDate,
      areaId: goal.areaId,
      area: goal.areaId ? toAreaSummary(areaById.get(goal.areaId)) : null,
      parentGoalId: goal.parentGoalId,
      parentGoalTitle: parentRow?.title ?? null,
      progressPct,
      driftDays,
      projects: linkedProjects,
      directTasks,
      habits: linkedHabits,
      childGoals: childNodes,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    };
  };

  const nodeById = new Map<string, HydratedGoalNode>();
  for (const g of rawGoals) {
    nodeById.set(g.id, buildNode(g, new Set()));
  }

  const flatGoals: HydratedGoalSummary[] = rawGoals.map((g) => {
    const node = nodeById.get(g.id)!;
    return {
      id: node.id,
      title: node.title,
      kind: node.kind,
      horizon: node.horizon,
      goalType: node.goalType,
      status: node.status,
      target: node.target,
      current: node.current,
      unit: node.unit,
      targetDate: node.targetDate,
      areaId: node.areaId,
      area: node.area,
      parentGoalId: node.parentGoalId,
      parentGoalTitle: node.parentGoalTitle,
      progressPct: node.progressPct,
      driftDays: node.driftDays,
    };
  });

  const cleanHorizon = options?.horizon?.trim().toLowerCase() || "all";
  const cleanAreaId = options?.areaId?.trim() || null;

  const matchesFilter = (g: HydratedGoalNode): boolean => {
    if (cleanAreaId && g.areaId !== cleanAreaId) return false;
    if (cleanHorizon !== "all" && g.horizon !== cleanHorizon) return false;
    return true;
  };

  let goals: HydratedGoalNode[];

  if (cleanHorizon === "all" && !cleanAreaId) {
    goals = (childrenByParentId.get(null) ?? []).map((root) =>
      nodeById.get(root.id)!,
    );
  } else if (cleanHorizon === "long" && !cleanAreaId) {
    goals = rawGoals
      .filter((g) => g.horizon === "long")
      .map((g) => nodeById.get(g.id)!);
  } else {
    const matchingRows = rawGoals.filter((g) =>
      matchesFilter(nodeById.get(g.id)!),
    );
    const matchingIds = new Set(matchingRows.map((g) => g.id));

    const filterSubtree = (node: HydratedGoalNode): HydratedGoalNode => ({
      ...node,
      childGoals:
        cleanHorizon === "long"
          ? node.childGoals.filter(
              (c) => !cleanAreaId || c.areaId === cleanAreaId,
            )
          : node.childGoals
              .filter((c) => matchingIds.has(c.id))
              .map(filterSubtree),
    });

    goals = matchingRows
      .filter((g) => !g.parentGoalId || !matchingIds.has(g.parentGoalId))
      .map((g) => filterSubtree(nodeById.get(g.id)!));
  }

  return { goals, flatGoals, areas };
}

export async function createLifeOsGoal(
  input: CreateLifeGoalInput,
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsGoalRow> {
  const parsed = createLifeGoalSchema.parse(input);
  const prisma = resolveServiceClient(client);
  if (!prisma.lifeGoal) {
    throw new LifeOsError(
      "LifeGoal storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  await assertValidAreaId(parsed.areaId, prisma);
  await assertValidGoalId(parsed.parentGoalId, prisma);

  const targetDate =
    parsed.targetDate === null
      ? null
      : (parseTaskDueDate(parsed.targetDate) ?? null);

  const created = await prisma.lifeGoal.create({
    data: {
      title: parsed.title,
      // Life OS UI goals always use "custom" so canonical kinds (e.g. loan_principal) never collide.
      kind: "custom",
      horizon: parsed.horizon,
      goalType: parsed.goalType,
      status: parsed.status,
      target: parsed.target ?? null,
      current: parsed.current ?? null,
      unit: parsed.unit ?? null,
      note: parsed.note ?? null,
      targetDate,
      areaId: parsed.areaId ?? null,
      parentGoalId: parsed.parentGoalId ?? null,
    },
  });

  await invalidateHotCacheIfLive(client);
  return created;
}

export async function updateLifeOsGoal(
  id: string,
  input: UpdateLifeGoalInput,
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsGoalRow> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Goal id is required.", 400, "INVALID_ID");
  }

  const parsed = updateLifeGoalSchema.parse(input);
  const prisma = resolveServiceClient(client);
  if (!prisma.lifeGoal) {
    throw new LifeOsError(
      "LifeGoal storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.lifeGoal.findUnique({ where: { id: cleanId } });
  if (!existing) {
    throw new LifeOsError("Goal not found.", 404, "NOT_FOUND");
  }

  if (parsed.areaId !== undefined) {
    await assertValidAreaId(parsed.areaId, prisma);
  }

  if (parsed.parentGoalId !== undefined && parsed.parentGoalId !== null) {
    await assertValidGoalId(parsed.parentGoalId, prisma);
    const allGoals = await prisma.lifeGoal.findMany();
    if (wouldCreateGoalCycle(cleanId, parsed.parentGoalId, allGoals)) {
      throw new LifeOsError(
        "A goal cannot be its own parent or nested under one of its descendants.",
        400,
        "GOAL_CYCLE",
      );
    }
  }

  const data: Record<string, unknown> = {
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.horizon !== undefined ? { horizon: parsed.horizon } : {}),
    ...(parsed.goalType !== undefined ? { goalType: parsed.goalType } : {}),
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
    ...(parsed.target !== undefined ? { target: parsed.target ?? null } : {}),
    ...(parsed.current !== undefined
      ? { current: parsed.current ?? null }
      : {}),
    ...(parsed.unit !== undefined ? { unit: parsed.unit ?? null } : {}),
    ...(parsed.note !== undefined ? { note: parsed.note ?? null } : {}),
    ...(parsed.areaId !== undefined ? { areaId: parsed.areaId ?? null } : {}),
    ...(parsed.parentGoalId !== undefined
      ? { parentGoalId: parsed.parentGoalId ?? null }
      : {}),
    updatedAt: new Date(),
  };

  if (parsed.targetDate !== undefined) {
    data.targetDate =
      parsed.targetDate === null
        ? null
        : (parseTaskDueDate(parsed.targetDate) ?? null);
  }

  const updated = await prisma.lifeGoal.update({
    where: { id: cleanId },
    data,
  });

  await invalidateHotCacheIfLive(client);
  return updated;
}

export async function deleteLifeOsGoal(
  id: string,
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsGoalRow> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Goal id is required.", 400, "INVALID_ID");
  }
  const prisma = resolveServiceClient(client);
  if (!prisma.lifeGoal) {
    throw new LifeOsError(
      "LifeGoal storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.lifeGoal.findUnique({ where: { id: cleanId } });
  if (!existing) {
    throw new LifeOsError("Goal not found.", 404, "NOT_FOUND");
  }

  const deleted = await prisma.lifeGoal.delete({ where: { id: cleanId } });
  await invalidateHotCacheIfLive(client);
  return deleted;
}

// ============================================================================
// WorkspaceProjects Read & Mutations
// ============================================================================

export async function listHydratedWorkspaceProjects(
  options?: {
    status?: string;
    areaId?: string;
    goalId?: string;
    now?: Date;
  },
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceProject[]> {
  const prisma = resolveServiceClient(client);
  const now = options?.now ?? new Date();

  const [projects, areas, goals, tasks, subtasks] = await Promise.all([
    listWorkspaceProjects(
      {
        status: options?.status,
        areaId: options?.areaId,
        goalId: options?.goalId,
      },
      prisma,
    ),
    listLifeAreas({ includeArchived: true }, prisma),
    prisma.lifeGoal ? prisma.lifeGoal.findMany() : Promise.resolve([]),
    prisma.jarvisTask ? prisma.jarvisTask.findMany() : Promise.resolve([]),
    prisma.taskSubtask ? prisma.taskSubtask.findMany() : Promise.resolve([]),
  ]);

  const areaById = new Map(areas.map((a) => [a.id, a]));
  const goalById = new Map(goals.map((g) => [g.id, g]));

  const subtasksByTaskId = new Map<string, TaskSubtaskRecord[]>();
  for (const sub of subtasks) {
    const bucket = subtasksByTaskId.get(sub.taskId) ?? [];
    bucket.push(sub);
    subtasksByTaskId.set(sub.taskId, bucket);
  }

  const tasksByProjectId = new Map<string, LifeOsTaskRow[]>();
  for (const task of tasks) {
    if (!task.workspaceProjectId) continue;
    const bucket = tasksByProjectId.get(task.workspaceProjectId) ?? [];
    bucket.push(task);
    tasksByProjectId.set(task.workspaceProjectId, bucket);
  }

  return projects.map((project) => {
    const projTasks = tasksByProjectId.get(project.id) ?? [];
    const progressTasks = projTasks.map((t) => ({
      status: t.status,
      subtasks: subtasksByTaskId.get(t.id) ?? [],
    }));
    const completedTasks = projTasks.filter(
      (t) => normalizeTaskStatus(t.status) === "completed",
    );
    const goal = project.goalId ? goalById.get(project.goalId) : undefined;

    return {
      ...project,
      area: project.areaId ? toAreaSummary(areaById.get(project.areaId)) : null,
      goal: goal
        ? {
            id: goal.id,
            title: goal.title,
            horizon: goal.horizon,
            goalType: goal.goalType,
          }
        : null,
      progressPct: computeProjectProgressPct(progressTasks),
      taskCount: projTasks.length,
      completedTaskCount: completedTasks.length,
      driftDays: daysSinceLastActivity(
        completedTasks.map((t) => t.updatedAt),
        now,
      ),
    };
  });
}

export async function createLifeOsProject(
  input: CreateWorkspaceProjectInput,
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceProject> {
  const parsed = createWorkspaceProjectSchema.parse(input);
  const prisma = resolveServiceClient(client);

  await assertValidAreaId(parsed.areaId, prisma);
  await assertValidGoalId(parsed.goalId, prisma);

  const created = await createWorkspaceProject(parsed, prisma);
  const hydrated = await listHydratedWorkspaceProjects({}, prisma);
  return (
    hydrated.find((p) => p.id === created.id) ?? {
      ...created,
      area: null,
      goal: null,
      progressPct: 0,
      taskCount: 0,
      completedTaskCount: 0,
      driftDays: null,
    }
  );
}

export async function updateLifeOsProject(
  id: string,
  input: UpdateWorkspaceProjectInput,
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceProject> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Project id is required.", 400, "INVALID_ID");
  }

  const parsed = updateWorkspaceProjectSchema.parse(input);
  const prisma = resolveServiceClient(client);

  const existing = await getWorkspaceProjectById(cleanId, prisma);
  if (!existing) {
    throw new LifeOsError("Workspace project not found.", 404, "NOT_FOUND");
  }

  if (parsed.areaId !== undefined) {
    await assertValidAreaId(parsed.areaId, prisma);
  }
  if (parsed.goalId !== undefined) {
    await assertValidGoalId(parsed.goalId, prisma);
  }

  const updated = await updateWorkspaceProject(cleanId, parsed, prisma);
  const hydrated = await listHydratedWorkspaceProjects({}, prisma);
  return (
    hydrated.find((p) => p.id === updated.id) ?? {
      ...updated,
      area: null,
      goal: null,
      progressPct: 0,
      taskCount: 0,
      completedTaskCount: 0,
      driftDays: null,
    }
  );
}

export async function deleteLifeOsProject(
  id: string,
  client?: LifeOsServicePrismaClient,
): Promise<WorkspaceProjectRecord> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Project id is required.", 400, "INVALID_ID");
  }
  const prisma = resolveServiceClient(client);
  const existing = await getWorkspaceProjectById(cleanId, prisma);
  if (!existing) {
    throw new LifeOsError("Workspace project not found.", 404, "NOT_FOUND");
  }

  return deleteWorkspaceProject(cleanId, prisma);
}

// ============================================================================
// JarvisTask + TaskSubtask Read & Mutations
// ============================================================================

export async function listWorkspaceTasks(
  options?: {
    status?: string;
    priority?: string;
    workspaceProjectId?: string;
    goalId?: string;
  },
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceTask[]> {
  const prisma = resolveServiceClient(client);
  if (!prisma.jarvisTask) return [];

  const [tasks, subtasks, projects, areas, goals] = await Promise.all([
    prisma.jarvisTask.findMany({
      orderBy: [{ createdAt: "desc" }],
    }),
    prisma.taskSubtask
      ? prisma.taskSubtask.findMany({
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        })
      : Promise.resolve([]),
    listWorkspaceProjects({}, prisma),
    listLifeAreas({ includeArchived: true }, prisma),
    prisma.lifeGoal ? prisma.lifeGoal.findMany() : Promise.resolve([]),
  ]);

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const areaById = new Map(areas.map((a) => [a.id, a]));
  const goalById = new Map(goals.map((g) => [g.id, g]));

  const subtasksByTaskId = new Map<string, TaskSubtaskRecord[]>();
  for (const sub of subtasks) {
    const bucket = subtasksByTaskId.get(sub.taskId) ?? [];
    bucket.push(sub);
    subtasksByTaskId.set(sub.taskId, bucket);
  }

  return tasks
    .map((task) =>
      hydrateTaskRow(
        task,
        subtasksByTaskId.get(task.id) ?? [],
        projectById,
        areaById,
        goalById,
      ),
    )
    .filter((task) => {
      if (options?.status && options.status !== "all") {
        if (task.status !== normalizeTaskStatus(options.status)) return false;
      }
      if (options?.priority && options.priority !== "all") {
        if (task.priority !== options.priority) return false;
      }
      if (options?.workspaceProjectId) {
        if (task.workspaceProjectId !== options.workspaceProjectId)
          return false;
      }
      if (options?.goalId) {
        if (task.goalId !== options.goalId) return false;
      }
      return true;
    });
}

export async function createWorkspaceTask(
  input: CreateWorkspaceTaskInput,
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceTask> {
  const parsed = createWorkspaceTaskSchema.parse(input);
  const prisma = resolveServiceClient(client);
  if (!prisma.jarvisTask) {
    throw new LifeOsError(
      "JarvisTask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  await assertValidProjectId(parsed.workspaceProjectId, prisma);
  await assertValidGoalId(parsed.goalId, prisma);

  const dueDate =
    parsed.dueDate === null ? null : (parseTaskDueDate(parsed.dueDate) ?? null);
  const writeStatus = normalizeTaskStatus(parsed.status);

  const created = await prisma.jarvisTask.create({
    data: {
      title: parsed.title,
      description: parsed.description ?? null,
      status: writeStatus,
      priority: parsed.priority,
      projectTag: parsed.projectTag,
      dueDate,
      estimatedMinutes: parsed.estimatedMinutes ?? null,
      workspaceProjectId: parsed.workspaceProjectId ?? null,
      goalId: parsed.goalId ?? null,
    },
  });

  if (parsed.subtasks && parsed.subtasks.length > 0) {
    for (let i = 0; i < parsed.subtasks.length; i++) {
      const sub = parsed.subtasks[i]!;
      await createTaskSubtask(
        {
          taskId: created.id,
          title: sub.title,
          isCompleted: sub.isCompleted,
          sortOrder: i,
        },
        prisma,
      );
    }
  }

  await invalidateHotCacheIfLive(client);
  const hydrated = await listWorkspaceTasks({}, prisma);
  return hydrated.find((t) => t.id === created.id)!;
}

export async function updateWorkspaceTask(
  id: string,
  input: UpdateWorkspaceTaskInput,
  client?: LifeOsServicePrismaClient,
): Promise<HydratedWorkspaceTask> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Task id is required.", 400, "INVALID_ID");
  }
  const parsed = updateWorkspaceTaskSchema.parse(input);
  const prisma = resolveServiceClient(client);
  if (!prisma.jarvisTask) {
    throw new LifeOsError(
      "JarvisTask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.jarvisTask.findUnique({
    where: { id: cleanId },
  });
  if (!existing) {
    throw new LifeOsError("Task not found.", 404, "NOT_FOUND");
  }

  if (parsed.workspaceProjectId !== undefined) {
    await assertValidProjectId(parsed.workspaceProjectId, prisma);
  }
  if (parsed.goalId !== undefined) {
    await assertValidGoalId(parsed.goalId, prisma);
  }

  const data: Record<string, unknown> = {
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.description !== undefined
      ? { description: parsed.description ?? null }
      : {}),
    ...(parsed.status !== undefined
      ? { status: normalizeTaskStatus(parsed.status) }
      : {}),
    ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
    ...(parsed.projectTag !== undefined
      ? { projectTag: parsed.projectTag }
      : {}),
    ...(parsed.estimatedMinutes !== undefined
      ? { estimatedMinutes: parsed.estimatedMinutes ?? null }
      : {}),
    ...(parsed.workspaceProjectId !== undefined
      ? { workspaceProjectId: parsed.workspaceProjectId ?? null }
      : {}),
    ...(parsed.goalId !== undefined ? { goalId: parsed.goalId ?? null } : {}),
    updatedAt: new Date(),
  };

  if (parsed.dueDate !== undefined) {
    data.dueDate =
      parsed.dueDate === null
        ? null
        : (parseTaskDueDate(parsed.dueDate) ?? null);
  }

  await prisma.jarvisTask.update({
    where: { id: cleanId },
    data,
  });

  await invalidateHotCacheIfLive(client);
  const hydrated = await listWorkspaceTasks({}, prisma);
  return hydrated.find((t) => t.id === cleanId)!;
}

export async function deleteWorkspaceTask(
  id: string,
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsTaskRow> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new LifeOsError("Task id is required.", 400, "INVALID_ID");
  }
  const prisma = resolveServiceClient(client);
  if (!prisma.jarvisTask) {
    throw new LifeOsError(
      "JarvisTask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.jarvisTask.findUnique({
    where: { id: cleanId },
  });
  if (!existing) {
    throw new LifeOsError("Task not found.", 404, "NOT_FOUND");
  }

  const deleted = await prisma.jarvisTask.delete({ where: { id: cleanId } });
  await invalidateHotCacheIfLive(client);
  return deleted;
}

export async function createTaskSubtaskForTask(
  taskId: string,
  input: { title: string; isCompleted?: boolean; sortOrder?: number },
  client?: LifeOsServicePrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanTaskId = taskId.trim();
  if (!cleanTaskId) {
    throw new LifeOsError("Task id is required.", 400, "INVALID_ID");
  }
  const parsed = createTaskSubtaskSchema.parse({
    taskId: cleanTaskId,
    title: input.title,
    isCompleted: input.isCompleted ?? false,
    sortOrder: input.sortOrder ?? 0,
  });

  const prisma = resolveServiceClient(client);
  if (!prisma.jarvisTask) {
    throw new LifeOsError(
      "JarvisTask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }
  const task = await prisma.jarvisTask.findUnique({
    where: { id: cleanTaskId },
  });
  if (!task) {
    throw new LifeOsError("Parent task not found.", 404, "NOT_FOUND");
  }

  const created = await createTaskSubtask(parsed, prisma);
  await invalidateHotCacheIfLive(client);
  return created;
}

export async function updateTaskSubtaskForTask(
  taskId: string,
  subtaskId: string,
  input: {
    title?: string;
    isCompleted?: boolean;
    sortOrder?: number;
    toggle?: boolean;
  },
  client?: LifeOsServicePrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanTaskId = taskId.trim();
  const cleanSubtaskId = subtaskId.trim();
  if (!cleanTaskId || !cleanSubtaskId) {
    throw new LifeOsError(
      "Task and subtask ids are required.",
      400,
      "INVALID_ID",
    );
  }

  const prisma = resolveServiceClient(client);
  if (!prisma.taskSubtask) {
    throw new LifeOsError(
      "TaskSubtask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.taskSubtask.findUnique({
    where: { id: cleanSubtaskId },
  });
  if (!existing || existing.taskId !== cleanTaskId) {
    throw new LifeOsError("Subtask not found.", 404, "NOT_FOUND");
  }

  const nextCompleted =
    input.toggle === true && input.isCompleted === undefined
      ? !existing.isCompleted
      : input.isCompleted;

  const parsed = updateTaskSubtaskSchema.parse({
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(nextCompleted !== undefined ? { isCompleted: nextCompleted } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  });

  const updated = await updateTaskSubtask(cleanSubtaskId, parsed, prisma);
  await invalidateHotCacheIfLive(client);
  return updated;
}

export async function deleteTaskSubtaskForTask(
  taskId: string,
  subtaskId: string,
  client?: LifeOsServicePrismaClient,
): Promise<TaskSubtaskRecord> {
  const cleanTaskId = taskId.trim();
  const cleanSubtaskId = subtaskId.trim();
  if (!cleanTaskId || !cleanSubtaskId) {
    throw new LifeOsError(
      "Task and subtask ids are required.",
      400,
      "INVALID_ID",
    );
  }

  const prisma = resolveServiceClient(client);
  if (!prisma.taskSubtask) {
    throw new LifeOsError(
      "TaskSubtask storage is unavailable.",
      500,
      "UNAVAILABLE",
    );
  }

  const existing = await prisma.taskSubtask.findUnique({
    where: { id: cleanSubtaskId },
  });
  if (!existing || existing.taskId !== cleanTaskId) {
    throw new LifeOsError("Subtask not found.", 404, "NOT_FOUND");
  }

  const deleted = await deleteTaskSubtask(cleanSubtaskId, prisma);
  await invalidateHotCacheIfLive(client);
  return deleted;
}
