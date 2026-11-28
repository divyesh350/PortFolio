/**
 * @file goal-blueprint-executor.ts
 * @description Executes an approved `goal_blueprint` JarvisProposal by creating
 *              Workspace Projects, Tasks, and HabitDefinitions linked to the goal and area.
 *              Called from proposal-repository.ts via dynamic import to avoid circular deps.
 *
 * @responsibilities
 * - Parse the blueprint payload validated by goalBlueprintSchema.
 * - Create WorkspaceProject rows linked to goalId and areaId.
 * - Create JarvisTask rows linked to the matching project title (1 exact match).
 * - Upsert HabitDefinition rows linked to the goal.
 *
 * @dependencies
 * - src/server/jarvis/proposal-repository.ts: ProposalPrismaClient
 * - src/server/jarvis/life-os/goal-architect.ts: goalBlueprintSchema
 *
 * @usedBy
 * - src/server/jarvis/proposal-repository.ts (dynamic import)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { ProposalPrismaClient } from "../proposal-repository";
import { goalBlueprintSchema } from "./goal-architect";

export async function approveGoalBlueprintPayload(
  payload: Record<string, unknown>,
  tx: ProposalPrismaClient,
): Promise<{
  createdProjects: number;
  createdTasks: number;
  createdHabits: number;
}> {
  const goalId =
    typeof payload.goalId === "string" ? payload.goalId : undefined;
  const areaId =
    typeof payload.areaId === "string" ? payload.areaId : undefined;

  const parsed = goalBlueprintSchema.safeParse({
    projects: payload.projects,
    tasks: payload.tasks,
    habits: payload.habits,
  });

  if (!parsed.success) {
    throw new Error(
      `Goal blueprint payload is invalid: ${parsed.error.message}`,
    );
  }

  const blueprint = parsed.data;
  const prisma = tx as unknown as {
    workspaceProject?: {
      create(args: { data: unknown }): Promise<{ id: string; title: string }>;
    };
    jarvisTask?: {
      create(args: { data: unknown }): Promise<{ id: string }>;
    };
    habitDefinition?: {
      findFirst(args: {
        where: { name: string };
      }): Promise<{ id: string } | null>;
      create(args: { data: unknown }): Promise<{ id: string }>;
      update(args: {
        where: { id: string };
        data: unknown;
      }): Promise<{ id: string }>;
    };
  };

  let createdProjects = 0;
  let createdTasks = 0;
  let createdHabits = 0;

  // Build a title→id map for projects as we create them
  const projectIdByTitle = new Map<string, string>();

  if (prisma.workspaceProject) {
    for (const proj of blueprint.projects) {
      const created = await prisma.workspaceProject.create({
        data: {
          title: proj.title,
          summary: proj.summary ?? null,
          priority: proj.priority ?? "medium",
          status: "active",
          ...(goalId ? { goalId } : {}),
          ...(areaId ? { areaId } : {}),
        },
      });
      projectIdByTitle.set(proj.title, created.id);
      createdProjects++;
    }
  }

  if (prisma.jarvisTask) {
    for (const task of blueprint.tasks) {
      const projectId = projectIdByTitle.get(task.projectTitle);
      await prisma.jarvisTask.create({
        data: {
          title: task.title,
          priority: task.priority ?? "medium",
          status: "todo",
          projectTag: "personal",
          ...(projectId ? { workspaceProjectId: projectId } : {}),
          ...(goalId ? { goalId } : {}),
          ...(task.dueDate ? { dueDate: new Date(task.dueDate) } : {}),
        },
      });
      createdTasks++;
    }
  }

  if (prisma.habitDefinition) {
    for (const habit of blueprint.habits) {
      const existing = await prisma.habitDefinition.findFirst({
        where: { name: habit.name },
      });
      if (existing) {
        // Link to goal if not already linked
        await prisma.habitDefinition.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            ...(goalId ? { goalId } : {}),
          },
        });
      } else {
        await prisma.habitDefinition.create({
          data: {
            name: habit.name,
            description: habit.description ?? null,
            targetDays: habit.targetDays ?? 5,
            isActive: true,
            ...(goalId ? { goalId } : {}),
          },
        });
      }
      createdHabits++;
    }
  }

  return { createdProjects, createdTasks, createdHabits };
}
