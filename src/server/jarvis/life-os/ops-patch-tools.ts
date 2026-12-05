/**
 * @file ops-patch-tools.ts
 * @description Fuzzy entity resolution and full-field patch tool handlers for JARVIS v8 OpsAgent:
 *              `updateTask`, `updateWorkspaceProject`, `updateLifeGoal`, `updateHabitDefinition`,
 *              plus fuzzy-enabled `completeTask`, `logHabit`, and `createTask` duplicate protection.
 *
 * @responsibilities
 * - Load live candidate pools from Prisma (or fallback to `hotContext.compactProfile.entityIndex`).
 * - Resolve partial/informal titles via `resolveEntityByFuzzyTitle`.
 * - Save Redis `PendingActionContext` (`jarvis:pending-slot:<channel>`) and emit `askUser`-style
 *   `pendingQuestion` when ambiguous, never exposing internal IDs.
 * - Execute full-field updates across Tasks/Subtasks, WorkspaceProjects, LifeGoals (with proposal
 *   gating on `target`/`targetDate`), and HabitDefinitions.
 *
 * @dependencies
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/habit-repository: getHabitStreak, logHabitEntry
 * - src/server/jarvis/life-os/entity-resolver: resolveEntityByFuzzyTitle, savePendingActionSlot, formatDisambiguationOptions
 * - src/server/jarvis/life-os/habits-service: updateLifeOsHabit
 * - src/server/jarvis/life-os/life-os-repository: listLifeAreas, listWorkspaceProjects, updateWorkspaceProject
 * - src/server/jarvis/life-os/life-os-service: createTaskSubtaskForTask, listLifeOsGoals, updateLifeOsGoal, updateLifeOsProject, updateTaskSubtaskForTask, updateWorkspaceTask
 * - src/server/jarvis/profile-repository: listHabitDefinitions, listLifeGoals
 * - src/server/jarvis/proposal-repository: createProposal
 * - src/server/jarvis/task-repository: completeTask, parseTaskDueDate
 * - src/server/jarvis/tool-definitions: Zod patch schemas
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - tests/jarvis-v8-m1.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { getPrisma } from "@/server/db/prisma";
import {
  buildHabitActionChips,
  buildTaskActionChips,
  mergeActionChips,
  type ActionChip,
} from "../formatters/outbound-formatter";
import { getHabitStreak, logHabitEntry } from "../habit-repository";
import { makeChangedWriteResult, makeNoopWriteResult } from "../write-result";
import {
  listHabitDefinitions,
  listLifeGoals,
  type ProfilePrismaClient,
} from "../profile-repository";
import { createProposal } from "../proposal-repository";
import {
  completeTask,
  parseTaskDueDate,
  type TaskRecord,
} from "../task-repository";
import {
  updateHabitDefinitionArgsSchema,
  updateLifeGoalArgsSchema,
  updateTaskArgsSchema,
  updateWorkspaceProjectArgsSchema,
} from "../tool-definitions";
import type { ToolExecutionContext } from "../tool-orchestrator";
import {
  formatDisambiguationOptions,
  resolveEntityByFuzzyTitle,
  savePendingActionSlot,
  type EntityCandidateInput,
  type EntityDomain,
  type EntityResolutionResult,
} from "./entity-resolver";
import {
  updateLifeOsHabit,
  type HabitStudioPrismaClient,
} from "./habits-service";
import {
  listLifeAreas,
  listWorkspaceProjects,
  updateWorkspaceProject,
  type LifeOsPrismaClient,
} from "./life-os-repository";
import {
  createTaskSubtaskForTask,
  listLifeOsGoals,
  updateLifeOsGoal,
  updateLifeOsProject,
  updateTaskSubtaskForTask,
  updateWorkspaceTask,
  type LifeOsServicePrismaClient,
} from "./life-os-service";
import { normalizeTaskStatus } from "./progress-engine";

function resolvePrisma(ctx: ToolExecutionContext): Record<string, unknown> {
  return (ctx.prisma ?? getPrisma()) as unknown as Record<string, unknown>;
}

function pushActionChips(
  ctx: ToolExecutionContext,
  chips: ReadonlyArray<ActionChip>,
): void {
  if (chips.length === 0) return;
  ctx.actionChips = mergeActionChips([ctx.actionChips ?? [], chips]);
}

async function triggerDisambiguation(
  domain: EntityDomain,
  toolName: string,
  query: string,
  partialArgs: Record<string, unknown>,
  resolution: EntityResolutionResult,
  ctx: ToolExecutionContext,
) {
  const candidates = resolution.candidates.slice(0, 5);
  let options = formatDisambiguationOptions(candidates);
  if (options.length === 1) {
    options = [options[0]!, "Cancel"];
  }
  const question = `Which ${domain} did you mean for "${query}"?`;

  await savePendingActionSlot(
    ctx.channel ?? "web",
    {
      toolName,
      domain,
      partialArgs,
      candidateIds: candidates.map((c) => c.id),
      candidates: candidates.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status ?? null,
        parentTitle: c.parentTitle ?? null,
      })),
      createdAt: new Date().toISOString(),
    },
    ctx.pendingSlotRedis,
  );

  ctx.pendingQuestion = {
    question,
    options: options.slice(0, 5),
    topic: `disambiguate_${domain}`,
  };

  return {
    needsDisambiguation: true,
    asked: true,
    question,
    options: ctx.pendingQuestion.options,
  };
}

async function loadTaskCandidates(
  ctx: ToolExecutionContext,
  options?: { activeOnly?: boolean },
): Promise<Array<EntityCandidateInput & { raw?: TaskRecord }>> {
  const prisma = resolvePrisma(ctx) as {
    jarvisTask?: { findMany?: (args?: unknown) => Promise<TaskRecord[]> };
  };

  if (typeof prisma.jarvisTask?.findMany === "function") {
    const [tasks, projects] = await Promise.all([
      prisma.jarvisTask.findMany({ orderBy: { createdAt: "desc" } }),
      listWorkspaceProjects(
        {},
        ctx.prisma as LifeOsPrismaClient | undefined,
      ).catch(() => []),
    ]);
    const projTitleById = new Map(projects.map((p) => [p.id, p.title]));
    return tasks
      .filter((t) =>
        options?.activeOnly
          ? normalizeTaskStatus(t.status) !== "completed"
          : true,
      )
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        parentTitle: t.workspaceProjectId
          ? (projTitleById.get(t.workspaceProjectId) ?? null)
          : null,
        raw: t,
      }));
  }

  const cached = ctx.hotContext?.compactProfile.entityIndex?.tasks ?? [];
  return cached.filter((t) =>
    options?.activeOnly ? normalizeTaskStatus(t.status) !== "completed" : true,
  );
}

async function loadProjectCandidates(
  ctx: ToolExecutionContext,
): Promise<EntityCandidateInput[]> {
  const prisma = resolvePrisma(ctx) as LifeOsPrismaClient;
  if (typeof prisma.workspaceProject?.findMany === "function") {
    const projects = await listWorkspaceProjects({}, prisma).catch(() => []);
    return projects.map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
    }));
  }
  return ctx.hotContext?.compactProfile.entityIndex?.projects ?? [];
}

async function loadGoalCandidates(
  ctx: ToolExecutionContext,
): Promise<Array<EntityCandidateInput & { kind?: string }>> {
  const prisma = resolvePrisma(ctx) as LifeOsServicePrismaClient;
  if (typeof prisma.lifeGoal?.findMany === "function") {
    const goals = await listLifeOsGoals(undefined, prisma).catch(async () =>
      listLifeGoals(ctx.prisma as ProfilePrismaClient | undefined),
    );
    return goals.map((g) => ({
      id: g.id,
      title: g.title,
      status: (g as { status?: string }).status ?? "active",
      kind: g.kind,
    }));
  }
  return ctx.hotContext?.compactProfile.entityIndex?.goals ?? [];
}

async function loadHabitCandidates(
  ctx: ToolExecutionContext,
): Promise<EntityCandidateInput[]> {
  const prisma = resolvePrisma(ctx) as ProfilePrismaClient;
  if (typeof prisma.habitDefinition?.findMany === "function") {
    const habits = await listHabitDefinitions(false, prisma).catch(() => []);
    return habits.map((h) => ({
      id: h.id,
      title: h.name,
      status: h.isActive ? "active" : "inactive",
    }));
  }
  return ctx.hotContext?.compactProfile.entityIndex?.habits ?? [];
}

async function resolveProjectLink(
  query: string | null | undefined,
  ctx: ToolExecutionContext,
): Promise<
  | { ok: true; projectId: string | null; title?: string }
  | { ok: false; error: string }
> {
  if (query === undefined) return { ok: true, projectId: null };
  if (query === null || !query.trim()) return { ok: true, projectId: null };
  const candidates = await loadProjectCandidates(ctx);
  const res = resolveEntityByFuzzyTitle("project", query, candidates);
  if (res.status === "matched" && res.matched) {
    return { ok: true, projectId: res.matched.id, title: res.matched.title };
  }
  const available = candidates
    .map((c) => c.title)
    .filter(Boolean)
    .join(", ");
  return {
    ok: false,
    error:
      res.status === "ambiguous"
        ? `Multiple projects match "${query}": ${res.candidates.map((c) => c.title).join(", ")}.`
        : `No workspace project matches "${query}".${available ? ` Active projects: ${available}.` : ""}`,
  };
}

async function resolveGoalLink(
  query: string | null | undefined,
  ctx: ToolExecutionContext,
): Promise<
  | { ok: true; goalId: string | null; title?: string }
  | { ok: false; error: string }
> {
  if (query === undefined) return { ok: true, goalId: null };
  if (query === null || !query.trim()) return { ok: true, goalId: null };
  const candidates = await loadGoalCandidates(ctx);
  const res = resolveEntityByFuzzyTitle("goal", query, candidates);
  if (res.status === "matched" && res.matched) {
    return { ok: true, goalId: res.matched.id, title: res.matched.title };
  }
  const available = candidates
    .map((c) => c.title)
    .filter(Boolean)
    .join(", ");
  return {
    ok: false,
    error:
      res.status === "ambiguous"
        ? `Multiple goals match "${query}": ${res.candidates.map((c) => c.title).join(", ")}.`
        : `No goal matches "${query}".${available ? ` Active goals: ${available}.` : ""}`,
  };
}

async function resolveAreaLink(
  areaSlugOrName: string | null | undefined,
  ctx: ToolExecutionContext,
): Promise<{ ok: true; areaId: string | null } | { ok: false; error: string }> {
  if (areaSlugOrName === undefined) return { ok: true, areaId: null };
  if (areaSlugOrName === null || !areaSlugOrName.trim()) {
    return { ok: true, areaId: null };
  }
  const areas = await listLifeAreas(
    {},
    (ctx.prisma ?? getPrisma()) as unknown as LifeOsPrismaClient,
  ).catch(() => []);
  const needle = areaSlugOrName.trim().toLowerCase();
  const exact = areas.find(
    (a) => a.slug.toLowerCase() === needle || a.name.toLowerCase() === needle,
  );
  if (exact) return { ok: true, areaId: exact.id };
  const fuzzy = resolveEntityByFuzzyTitle(
    "project",
    areaSlugOrName,
    areas.map((a) => ({ id: a.id, title: a.name })),
  );
  if (fuzzy.status === "matched" && fuzzy.matched) {
    return { ok: true, areaId: fuzzy.matched.id };
  }
  return {
    ok: false,
    error: `No Life Area matches "${areaSlugOrName}".`,
  };
}

/**
 * Checks if a createTask title strongly fuzzy-matches an active non-completed task,
 * preventing duplicate task creation by updating/returning the existing task cleanly.
 */
export async function maybeDeduplicateCreateTask(
  args: {
    title: string;
    description?: string;
    priority?: "low" | "medium" | "high" | "urgent";
    projectTag?: string;
    dueDate?: Date;
    workspaceProjectId: string | null;
    goalId: string | null;
    matchedProjectTitle: string | null;
    matchedGoalTitle: string | null;
    subtasks?: Array<{ title: string }>;
  },
  ctx: ToolExecutionContext,
): Promise<unknown | null> {
  const candidates = await loadTaskCandidates(ctx, { activeOnly: true });
  if (candidates.length === 0) return null;

  const res = resolveEntityByFuzzyTitle("task", args.title, candidates);
  if (res.status === "ambiguous") {
    return triggerDisambiguation(
      "task",
      "updateTask",
      args.title,
      {
        ...(args.description !== undefined
          ? { description: args.description }
          : {}),
        ...(args.priority !== undefined ? { priority: args.priority } : {}),
        ...(args.dueDate !== undefined
          ? { dueDate: args.dueDate.toISOString() }
          : {}),
      },
      res,
      ctx,
    );
  }
  if (res.status !== "matched" || !res.matched) {
    return null;
  }

  const target = res.matched;
  const prisma = resolvePrisma(ctx) as LifeOsServicePrismaClient;
  const hasPatchFields =
    args.description !== undefined ||
    args.priority !== undefined ||
    args.dueDate !== undefined ||
    args.workspaceProjectId !== null ||
    args.goalId !== null ||
    (args.subtasks && args.subtasks.length > 0);

  if (hasPatchFields) {
    const patch: Record<string, unknown> = {
      ...(args.description !== undefined
        ? { description: args.description }
        : {}),
      ...(args.priority !== undefined ? { priority: args.priority } : {}),
      ...(args.dueDate !== undefined ? { dueDate: args.dueDate } : {}),
      ...(args.workspaceProjectId !== null
        ? { workspaceProjectId: args.workspaceProjectId }
        : {}),
      ...(args.goalId !== null ? { goalId: args.goalId } : {}),
    };
    if (typeof prisma.jarvisTask?.findUnique === "function") {
      await updateWorkspaceTask(
        target.id,
        patch,
        ctx.prisma ? prisma : undefined,
      );
      if (args.subtasks && args.subtasks.length > 0) {
        for (const sub of args.subtasks) {
          await createTaskSubtaskForTask(
            target.id,
            { title: sub.title },
            ctx.prisma ? prisma : undefined,
          );
        }
      }
    } else if (typeof prisma.jarvisTask?.update === "function") {
      await prisma.jarvisTask.update({ where: { id: target.id }, data: patch });
    }
    ctx.mutatedDomains.add("tasks");
  }

  pushActionChips(
    ctx,
    buildTaskActionChips({ id: target.id, title: target.title }, "pair"),
  );

  return {
    success: true,
    deduplicated: true,
    task: {
      title: target.title,
      priority: args.priority ?? "medium",
      projectTag: args.projectTag ?? "personal",
      dueDate: args.dueDate ?? null,
      ...(args.matchedProjectTitle
        ? { workspaceProjectTitle: args.matchedProjectTitle }
        : {}),
      ...(args.matchedGoalTitle ? { goalTitle: args.matchedGoalTitle } : {}),
    },
    message: hasPatchFields
      ? `Matched existing task "${target.title}" and updated it instead of creating a duplicate.`
      : `Task "${target.title}" already exists.`,
  };
}

/**
 * Completes a task using ID or fuzzy title lookup with Redis disambiguation on ambiguity.
 */
export async function executeFuzzyCompleteTaskTool(
  args: { taskId?: string; query?: string },
  ctx: ToolExecutionContext,
): Promise<unknown> {
  if (args.taskId) {
    const candidates = await loadTaskCandidates(ctx, { activeOnly: false });
    const exactId = candidates.find((c) => c.id === args.taskId);
    if (exactId || candidates.length === 0) {
      const task = await completeTask(args.taskId, ctx.prisma);
      ctx.mutatedDomains.add("tasks");
      return { success: true, completed: true, task };
    }
  }

  const lookupQuery = (args.query || args.taskId || "").trim();
  if (!lookupQuery) {
    return {
      success: false,
      completed: false,
      error: "Either taskId or query must be provided.",
    };
  }

  const activeCandidates = await loadTaskCandidates(ctx, { activeOnly: true });
  const res = resolveEntityByFuzzyTitle("task", lookupQuery, activeCandidates, {
    requireConfirmationOnWeakMatch: true,
  });

  if (res.status === "ambiguous") {
    return triggerDisambiguation(
      "task",
      "completeTask",
      lookupQuery,
      {},
      res,
      ctx,
    );
  }

  if (res.status === "matched" && res.matched) {
    const task = await completeTask(res.matched.id, ctx.prisma);
    ctx.mutatedDomains.add("tasks");
    pushActionChips(
      ctx,
      buildTaskActionChips({ id: task.id, title: task.title }, "completed"),
    );
    return {
      success: true,
      completed: true,
      task,
      message: `Completed task: "${task.title}"`,
    };
  }

  return {
    completed: false,
    message: `No pending task found matching "${lookupQuery}".`,
  };
}

/**
 * Logs a habit using exact or fuzzy habit name matching with Redis disambiguation on ambiguity.
 */
export async function executeFuzzyLogHabitTool(
  args: { habitName: string; completed?: boolean; notes?: string },
  ctx: ToolExecutionContext,
): Promise<unknown> {
  const candidates = await loadHabitCandidates(ctx);
  if (candidates.length > 0) {
    const res = resolveEntityByFuzzyTitle("habit", args.habitName, candidates, {
      requireConfirmationOnWeakMatch: true,
    });
    if (res.status === "ambiguous") {
      return triggerDisambiguation(
        "habit",
        "logHabit",
        args.habitName,
        {
          ...(args.completed !== undefined
            ? { completed: args.completed }
            : {}),
          ...(args.notes !== undefined ? { notes: args.notes } : {}),
        },
        res,
        ctx,
      );
    }
    const targetName =
      res.status === "matched" && res.matched
        ? res.matched.title
        : args.habitName;
    const habit = await logHabitEntry(
      {
        habitName: targetName,
        completed: args.completed,
        notes: args.notes,
      },
      ctx.prisma,
    );
    const streak = await getHabitStreak(habit.habitName, ctx.prisma);
    ctx.mutatedDomains.add("habits");
    pushActionChips(
      ctx,
      buildHabitActionChips(
        { name: habit.habitName, completedToday: habit.completed },
        habit.completed ? "logged" : "open",
      ),
    );
    return {
      success: true,
      habitName: habit.habitName,
      completed: habit.completed,
      streak,
    };
  }

  const habit = await logHabitEntry(args, ctx.prisma);
  const streak = await getHabitStreak(habit.habitName, ctx.prisma);
  ctx.mutatedDomains.add("habits");
  pushActionChips(
    ctx,
    buildHabitActionChips(
      { name: habit.habitName, completedToday: habit.completed },
      habit.completed ? "logged" : "open",
    ),
  );
  return {
    success: true,
    habitName: habit.habitName,
    completed: habit.completed,
    streak,
  };
}

/**
 * Full-field Task patch tool (`updateTask`) with fuzzy lookup, project/goal linking, and subtask support.
 */
export async function executeUpdateTaskTool(
  parsedJson: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<unknown> {
  const args = updateTaskArgsSchema.parse(parsedJson);
  const candidates = await loadTaskCandidates(ctx, { activeOnly: false });
  const res = resolveEntityByFuzzyTitle("task", args.queryOrId, candidates, {
    requireConfirmationOnWeakMatch: true,
  });

  if (res.status === "ambiguous") {
    const partialArgs: Record<string, unknown> = { ...args };
    delete partialArgs.queryOrId;
    return triggerDisambiguation(
      "task",
      "updateTask",
      args.queryOrId,
      partialArgs,
      res,
      ctx,
    );
  }

  if (res.status !== "matched" || !res.matched) {
    return {
      success: false,
      error: `No task found matching "${args.queryOrId}".`,
    };
  }

  const target = res.matched;
  let workspaceProjectId: string | null | undefined;
  if (args.projectQuery !== undefined) {
    const projRes = await resolveProjectLink(args.projectQuery, ctx);
    if (!projRes.ok) return { success: false, error: projRes.error };
    workspaceProjectId = projRes.projectId;
  }

  let goalId: string | null | undefined;
  if (args.goalQuery !== undefined) {
    const goalRes = await resolveGoalLink(args.goalQuery, ctx);
    if (!goalRes.ok) return { success: false, error: goalRes.error };
    goalId = goalRes.goalId;
  }

  const patch: Record<string, unknown> = {
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.description !== undefined
      ? { description: args.description }
      : {}),
    ...(args.status !== undefined ? { status: args.status } : {}),
    ...(args.priority !== undefined ? { priority: args.priority } : {}),
    ...(args.projectTag !== undefined ? { projectTag: args.projectTag } : {}),
    ...(args.estimatedMinutes !== undefined
      ? { estimatedMinutes: args.estimatedMinutes }
      : {}),
    ...(args.dueDate !== undefined
      ? {
          dueDate:
            args.dueDate === null
              ? null
              : (parseTaskDueDate(args.dueDate) ?? null),
        }
      : {}),
    ...(workspaceProjectId !== undefined ? { workspaceProjectId } : {}),
    ...(goalId !== undefined ? { goalId } : {}),
  };

  const prisma = resolvePrisma(ctx) as LifeOsServicePrismaClient;
  let updatedTitle = args.title ?? target.title;
  let updatedStatus = args.status ?? target.status ?? "todo";
  let updatedPriority: string = args.priority ?? "medium";
  let updatedDueDate: Date | null = null;

  if (Object.keys(patch).length > 0) {
    if (typeof prisma.jarvisTask?.findUnique === "function") {
      const updated = await updateWorkspaceTask(
        target.id,
        patch,
        ctx.prisma ? prisma : undefined,
      );
      updatedTitle = updated.title;
      updatedStatus = updated.status;
      updatedPriority = updated.priority;
      updatedDueDate = updated.dueDate;
    } else if (typeof prisma.jarvisTask?.update === "function") {
      const updated = await prisma.jarvisTask.update({
        where: { id: target.id },
        data: patch,
      });
      updatedTitle = updated.title;
      updatedStatus = updated.status;
      updatedPriority = updated.priority;
      updatedDueDate = updated.dueDate;
    }
  }

  if (args.addSubtasks && args.addSubtasks.length > 0) {
    for (const subTitle of args.addSubtasks) {
      await createTaskSubtaskForTask(
        target.id,
        { title: subTitle },
        ctx.prisma ? prisma : undefined,
      );
    }
  }

  let toggledSubtaskTitle: string | null = null;
  if (
    args.toggleSubtaskTitle &&
    typeof prisma.taskSubtask?.findMany === "function"
  ) {
    const subtasks = await prisma.taskSubtask.findMany({
      where: { taskId: target.id },
    });
    const subRes = resolveEntityByFuzzyTitle(
      "task",
      args.toggleSubtaskTitle,
      subtasks.map((s) => ({ id: s.id, title: s.title })),
      { requireConfirmationOnWeakMatch: true },
    );
    if (subRes.status === "matched" && subRes.matched) {
      await updateTaskSubtaskForTask(
        target.id,
        subRes.matched.id,
        { toggle: true },
        ctx.prisma ? prisma : undefined,
      );
      toggledSubtaskTitle = subRes.matched.title;
    }
  }

  ctx.mutatedDomains.add("tasks");
  if (
    workspaceProjectId !== undefined ||
    goalId !== undefined ||
    args.status !== undefined
  ) {
    ctx.mutatedDomains.add("goals");
  }

  const isCompletedTask =
    updatedStatus === "done" || updatedStatus === "completed";
  pushActionChips(
    ctx,
    buildTaskActionChips(
      { id: target.id, title: updatedTitle, status: updatedStatus },
      isCompletedTask ? "completed" : "pair",
    ),
  );

  return {
    success: true,
    task: {
      id: target.id,
      title: updatedTitle,
      status: updatedStatus,
      priority: updatedPriority,
      dueDate: updatedDueDate,
      ...(args.addSubtasks?.length ? { addedSubtasks: args.addSubtasks } : {}),
      ...(toggledSubtaskTitle ? { toggledSubtask: toggledSubtaskTitle } : {}),
    },
  };
}

/**
 * Full-field WorkspaceProject patch tool (`updateWorkspaceProject`).
 */
export async function executeUpdateWorkspaceProjectTool(
  parsedJson: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<unknown> {
  const args = updateWorkspaceProjectArgsSchema.parse(parsedJson);
  const candidates = await loadProjectCandidates(ctx);
  const res = resolveEntityByFuzzyTitle("project", args.queryOrId, candidates, {
    requireConfirmationOnWeakMatch: true,
  });

  if (res.status === "ambiguous") {
    const partialArgs: Record<string, unknown> = { ...args };
    delete partialArgs.queryOrId;
    return triggerDisambiguation(
      "project",
      "updateWorkspaceProject",
      args.queryOrId,
      partialArgs,
      res,
      ctx,
    );
  }

  if (res.status !== "matched" || !res.matched) {
    return {
      success: false,
      error: `No workspace project found matching "${args.queryOrId}".`,
    };
  }

  let goalId: string | null | undefined;
  if (args.goalQuery !== undefined) {
    const goalRes = await resolveGoalLink(args.goalQuery, ctx);
    if (!goalRes.ok) return { success: false, error: goalRes.error };
    goalId = goalRes.goalId;
  }

  let areaId: string | null | undefined;
  if (args.areaSlug !== undefined) {
    const areaRes = await resolveAreaLink(args.areaSlug, ctx);
    if (!areaRes.ok) return { success: false, error: areaRes.error };
    areaId = areaRes.areaId;
  }

  const patch: Record<string, unknown> = {
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.summary !== undefined ? { summary: args.summary } : {}),
    ...(args.status !== undefined ? { status: args.status } : {}),
    ...(args.priority !== undefined ? { priority: args.priority } : {}),
    ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
    ...(goalId !== undefined ? { goalId } : {}),
    ...(areaId !== undefined ? { areaId } : {}),
  };

  const prisma = resolvePrisma(ctx) as LifeOsServicePrismaClient;
  let updatedTitle = args.title ?? res.matched.title;
  let updatedStatus = args.status ?? res.matched.status ?? "active";
  let updatedPriority: string = args.priority ?? "medium";

  if (typeof prisma.workspaceProject?.findUnique === "function") {
    const updated = await updateLifeOsProject(
      res.matched.id,
      patch,
      ctx.prisma ? prisma : undefined,
    );
    updatedTitle = updated.title;
    updatedStatus = updated.status;
    updatedPriority = updated.priority;
  } else {
    const updated = await updateWorkspaceProject(
      res.matched.id,
      patch,
      ctx.prisma ? prisma : undefined,
    );
    updatedTitle = updated.title;
    updatedStatus = updated.status;
    updatedPriority = updated.priority;
  }

  ctx.mutatedDomains.add("goals");
  return {
    success: true,
    project: {
      title: updatedTitle,
      status: updatedStatus,
      priority: updatedPriority,
    },
  };
}

/**
 * Full-field LifeGoal patch tool (`updateLifeGoal`).
 * Writes immediate fields (`current`, `status`, `title`, `horizon`, `goalType`, `unit`, `note`,
 * `areaId`, `parentGoalId`) directly and gates `target` / `targetDate` through `JarvisProposal`.
 */
export async function executeUpdateLifeGoalTool(
  parsedJson: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<unknown> {
  const args = updateLifeGoalArgsSchema.parse(parsedJson);
  const candidates = await loadGoalCandidates(ctx);
  const res = resolveEntityByFuzzyTitle("goal", args.queryOrId, candidates, {
    requireConfirmationOnWeakMatch: true,
  });

  if (res.status === "ambiguous") {
    const partialArgs: Record<string, unknown> = { ...args };
    delete partialArgs.queryOrId;
    return triggerDisambiguation(
      "goal",
      "updateLifeGoal",
      args.queryOrId,
      partialArgs,
      res,
      ctx,
    );
  }

  if (res.status !== "matched" || !res.matched) {
    return {
      success: false,
      error: `No goal found matching "${args.queryOrId}".`,
    };
  }

  const targetGoal = res.matched;
  let areaId: string | null | undefined;
  if (args.areaSlug !== undefined) {
    const areaRes = await resolveAreaLink(args.areaSlug, ctx);
    if (!areaRes.ok) return { success: false, error: areaRes.error };
    areaId = areaRes.areaId;
  }

  let parentGoalId: string | null | undefined;
  if (args.parentGoalQuery !== undefined) {
    const parentRes = await resolveGoalLink(args.parentGoalQuery, ctx);
    if (!parentRes.ok) return { success: false, error: parentRes.error };
    parentGoalId = parentRes.goalId;
  }

  const immediatePatch: Record<string, unknown> = {
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.horizon !== undefined ? { horizon: args.horizon } : {}),
    ...(args.goalType !== undefined ? { goalType: args.goalType } : {}),
    ...(args.status !== undefined ? { status: args.status } : {}),
    ...(args.current !== undefined ? { current: args.current } : {}),
    ...(args.unit !== undefined ? { unit: args.unit } : {}),
    ...(args.note !== undefined ? { note: args.note } : {}),
    ...(areaId !== undefined ? { areaId } : {}),
    ...(parentGoalId !== undefined ? { parentGoalId } : {}),
  };

  const prisma = resolvePrisma(ctx) as LifeOsServicePrismaClient;
  const existingRow =
    typeof prisma.lifeGoal?.findUnique === "function"
      ? await prisma.lifeGoal
          .findUnique({ where: { id: targetGoal.id } })
          .catch(() => null)
      : null;

  if (existingRow) {
    const rec = existingRow as unknown as Record<string, unknown>;
    const immediateAllMatch = Object.entries(immediatePatch).every(
      ([k, v]) => rec[k] === v,
    );
    const targetMatches =
      args.target === undefined || rec.target === args.target;
    const targetDateStr =
      rec.targetDate instanceof Date
        ? rec.targetDate.toISOString().slice(0, 10)
        : typeof rec.targetDate === "string"
          ? rec.targetDate.slice(0, 10)
          : null;
    const targetDateMatches =
      args.targetDate === undefined ||
      targetDateStr ===
        (args.targetDate ? String(args.targetDate).slice(0, 10) : null);

    if (immediateAllMatch && targetMatches && targetDateMatches) {
      return {
        success: true,
        unchanged: true,
        status: "noop",
        reason: "already_matches",
        goal: {
          title: String(rec.title ?? targetGoal.title),
          target: rec.target ?? null,
          current: rec.current ?? null,
        },
        writeResult: makeNoopWriteResult({
          entity: "life_goal",
          id: targetGoal.id,
          data: {
            title: String(rec.title ?? targetGoal.title),
            target: rec.target ?? null,
            current: rec.current ?? null,
          },
          message: `Goal "${targetGoal.title}" already matches requested values.`,
        }),
      };
    }
  }

  let immediateUpdated = false;
  if (Object.keys(immediatePatch).length > 0) {
    if (typeof prisma.lifeGoal?.findUnique === "function") {
      await updateLifeOsGoal(
        targetGoal.id,
        immediatePatch,
        ctx.prisma ? prisma : undefined,
      );
    } else if (typeof prisma.lifeGoal?.update === "function") {
      await prisma.lifeGoal.update({
        where: { id: targetGoal.id },
        data: immediatePatch,
      });
    }
    immediateUpdated = true;
    ctx.mutatedDomains.add("goals");
  }

  const hasTargetChange =
    args.target !== undefined || args.targetDate !== undefined;
  if (hasTargetChange) {
    const parts: string[] = [];
    if (args.target !== undefined) parts.push(`target -> ${args.target}`);
    if (args.targetDate !== undefined) {
      parts.push(`targetDate -> ${args.targetDate ?? "cleared"}`);
    }
    const summary = `Update ${args.title ?? targetGoal.title} (${parts.join(", ")})`;
    const { proposal } = await createProposal(
      {
        source: "chat",
        kind: "update_goal",
        summary,
        payload: {
          targetType: "life_os_goal",
          id: targetGoal.id,
          title: args.title ?? targetGoal.title,
          ...(args.target !== undefined ? { target: args.target } : {}),
          ...(args.targetDate !== undefined
            ? { targetDate: args.targetDate }
            : {}),
        },
      },
      ctx.prisma,
    );
    ctx.createdProposals.push(proposal);
    return {
      proposed: true,
      ...(immediateUpdated ? { immediateUpdated: true, success: true } : {}),
      proposalId: proposal.id,
      summary: proposal.summary,
      message: immediateUpdated
        ? "Applied immediate progress/status changes and queued a proposal for the target/deadline change."
        : "Queued goal target/deadline change proposal awaiting approval.",
    };
  }

  return {
    success: true,
    status: "changed",
    goal: {
      title: args.title ?? targetGoal.title,
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.current !== undefined ? { current: args.current } : {}),
    },
    writeResult: makeChangedWriteResult({
      entity: "life_goal",
      id: targetGoal.id,
      data: {
        title: args.title ?? targetGoal.title,
        ...(args.status !== undefined ? { status: args.status } : {}),
        ...(args.current !== undefined ? { current: args.current } : {}),
      },
      message: `Updated goal "${args.title ?? targetGoal.title}".`,
    }),
  };
}

/**
 * Full-field HabitDefinition patch tool (`updateHabitDefinition`).
 */
export async function executeUpdateHabitDefinitionTool(
  parsedJson: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<unknown> {
  const args = updateHabitDefinitionArgsSchema.parse(parsedJson);
  const candidates = await loadHabitCandidates(ctx);
  const res = resolveEntityByFuzzyTitle("habit", args.habitQuery, candidates, {
    requireConfirmationOnWeakMatch: true,
  });

  if (res.status === "ambiguous") {
    const partialArgs: Record<string, unknown> = { ...args };
    delete partialArgs.habitQuery;
    return triggerDisambiguation(
      "habit",
      "updateHabitDefinition",
      args.habitQuery,
      partialArgs,
      res,
      ctx,
    );
  }

  if (res.status !== "matched" || !res.matched) {
    return {
      success: false,
      error: `No habit found matching "${args.habitQuery}".`,
    };
  }

  let areaId: string | null | undefined;
  if (args.areaSlug !== undefined) {
    const areaRes = await resolveAreaLink(args.areaSlug, ctx);
    if (!areaRes.ok) return { success: false, error: areaRes.error };
    areaId = areaRes.areaId;
  }

  let goalId: string | null | undefined;
  if (args.goalQuery !== undefined) {
    const goalRes = await resolveGoalLink(args.goalQuery, ctx);
    if (!goalRes.ok) return { success: false, error: goalRes.error };
    goalId = goalRes.goalId;
  }

  const patch: Record<string, unknown> = {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.description !== undefined
      ? { description: args.description }
      : {}),
    ...(args.cadence !== undefined ? { cadence: args.cadence } : {}),
    ...(args.scheduledDays !== undefined
      ? { scheduledDays: args.scheduledDays }
      : {}),
    ...(args.targetPerWeek !== undefined
      ? { targetPerWeek: args.targetPerWeek }
      : {}),
    ...(areaId !== undefined ? { areaId } : {}),
    ...(goalId !== undefined ? { goalId } : {}),
    ...(args.isActive !== undefined ? { isActive: args.isActive } : {}),
  };

  const prisma = resolvePrisma(ctx) as unknown as HabitStudioPrismaClient;
  let updatedName = args.name ?? res.matched.title;
  if (
    typeof prisma.habitDefinition?.findFirst === "function" &&
    typeof prisma.habitLog?.upsert === "function"
  ) {
    const updated = await updateLifeOsHabit(
      res.matched.id,
      patch,
      ctx.prisma ? prisma : undefined,
    );
    updatedName = updated.name;
  } else if (typeof prisma.habitDefinition?.update === "function") {
    const updated = await prisma.habitDefinition.update({
      where: { id: res.matched.id },
      data: patch,
    });
    updatedName = updated.name;
  }

  ctx.mutatedDomains.add("habits");
  ctx.mutatedDomains.add("goals");
  pushActionChips(ctx, buildHabitActionChips({ name: updatedName }, "pair"));

  return {
    success: true,
    habit: {
      name: updatedName,
      ...(args.cadence !== undefined ? { cadence: args.cadence } : {}),
      ...(args.targetPerWeek !== undefined
        ? { targetPerWeek: args.targetPerWeek }
        : {}),
      ...(args.isActive !== undefined ? { isActive: args.isActive } : {}),
    },
  };
}
