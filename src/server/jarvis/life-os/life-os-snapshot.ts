/**
 * @file life-os-snapshot.ts
 * @description `getLifeOsSnapshot` — returns areas, active goals with rollup percent,
 *              active project titles, today's tasks, and today's habits.
 *              All internal ids are stripped before the value is returned.
 *
 * @responsibilities
 * - Query LifeAreas, active LifeGoals, WorkspaceProjects, today tasks, and habits.
 * - Strip internal ids via `stripInternalIds`.
 * - Used by the OpsAgent `getLifeOsSnapshot` tool.
 *
 * @dependencies
 * - src/server/jarvis/formatters/outbound-formatter.ts: stripInternalIds
 * - src/server/jarvis/life-os/life-os-repository.ts: listLifeAreas, listWorkspaceProjects
 * - src/server/jarvis/life-os/life-os-service.ts: listGoalsTree
 * - src/server/jarvis/task-repository.ts: getTodayTasksSummary
 * - src/server/jarvis/habit-repository.ts: getTodayHabitsOverview
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { stripInternalIds } from "../formatters/outbound-formatter";
import { getTodayHabitsOverview } from "../habit-repository";
import { getTodayTasksSummary } from "../task-repository";
import { listLifeAreas, listWorkspaceProjects } from "./life-os-repository";
import { listGoalsTree } from "./life-os-service";
import type { LifeOsServicePrismaClient } from "./life-os-service";

export interface LifeOsSnapshotResult {
  areas: Array<{ name: string; slug: string }>;
  goals: Array<{
    title: string;
    progressPct: number;
    horizon: string;
    status: string;
  }>;
  projects: string[];
  todayTasks: Array<{ title: string; status: string; priority: string }>;
  todayHabits: Array<{ name: string; completedToday: boolean; streak: number }>;
}

/**
 * Returns a text-safe snapshot of the Life OS hierarchy with no internal ids.
 */
export async function getLifeOsSnapshot(
  client?: LifeOsServicePrismaClient,
): Promise<LifeOsSnapshotResult> {
  const [goalsTree, areas, projects, tasks, habits] = await Promise.all([
    listGoalsTree(undefined, client).catch(() => ({
      goals: [] as Array<{
        title: string;
        progressPct: number;
        horizon: string;
        status: string;
      }>,
      flatGoals: [] as Array<{
        title: string;
        progressPct: number;
        horizon: string;
        status: string;
      }>,
      areas: [],
    })),
    listLifeAreas({}, client as never).catch(() => []),
    listWorkspaceProjects({ status: "active" }, client as never).catch(
      () => [],
    ),
    getTodayTasksSummary(client as never).catch(() => ({
      tasks: [],
      pendingCount: 0,
      completedCount: 0,
    })),
    getTodayHabitsOverview(client as never).catch(() => []),
  ]);

  const activeGoals = goalsTree.flatGoals
    .filter(
      (g) =>
        g.status === "active" ||
        g.status === "on_track" ||
        g.status === "at_risk",
    )
    .slice(0, 10)
    .map((g) => ({
      title: stripInternalIds(g.title),
      progressPct: g.progressPct,
      horizon: g.horizon,
      status: g.status,
    }));

  const projectTitles = projects
    .slice(0, 10)
    .map((p) => stripInternalIds(p.title));

  const todayTasks = tasks.tasks
    .filter((t) => t.status === "pending" || t.status === "todo")
    .slice(0, 10)
    .map((t) => ({
      title: stripInternalIds(t.title),
      status: t.status,
      priority: t.priority,
    }));

  const todayHabits = habits.slice(0, 10).map((h) => ({
    name: stripInternalIds(h.name),
    completedToday: h.completedToday,
    streak: h.streak,
  }));

  return {
    areas: areas.slice(0, 10).map((a) => ({
      name: a.name,
      slug: a.slug,
    })),
    goals: activeGoals,
    projects: projectTitles,
    todayTasks,
    todayHabits,
  };
}

/**
 * Formats a Life OS snapshot as plain text with ids stripped (OpsAgent context).
 */
export function formatLifeOsSnapshotText(
  snapshot: LifeOsSnapshotResult,
): string {
  const lines: string[] = [
    "## Life OS Snapshot",
    "",
    "### Areas",
    ...(snapshot.areas.length > 0
      ? snapshot.areas.map((a) => `- ${a.name} (${a.slug})`)
      : ["- None"]),
    "",
    "### Goals",
    ...(snapshot.goals.length > 0
      ? snapshot.goals.map(
          (g) => `- ${g.title} — ${g.progressPct}% (${g.horizon}, ${g.status})`,
        )
      : ["- None"]),
    "",
    "### Projects",
    ...(snapshot.projects.length > 0
      ? snapshot.projects.map((t) => `- ${t}`)
      : ["- None"]),
    "",
    "### Today — Tasks",
    ...(snapshot.todayTasks.length > 0
      ? snapshot.todayTasks.map(
          (t) => `- [${t.status}] ${t.title} (${t.priority})`,
        )
      : ["- None"]),
    "",
    "### Today — Habits",
    ...(snapshot.todayHabits.length > 0
      ? snapshot.todayHabits.map(
          (h) =>
            `- ${h.name}${h.completedToday ? " ✓" : ""} (streak ${h.streak}d)`,
        )
      : ["- None"]),
  ];
  return stripInternalIds(lines.join("\n"));
}
