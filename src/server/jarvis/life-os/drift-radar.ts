/**
 * @file drift-radar.ts
 * @description Daily Asia/Kolkata drift detection for active LifeGoals and WorkspaceProjects.
 */

import { stripInternalIds } from "../formatters/outbound-formatter";
import { listWorkspaceProjects } from "./life-os-repository";
import {
  listLifeOsGoals,
  type LifeOsServicePrismaClient,
} from "./life-os-service";
import { daysSinceLastActivity } from "./progress-engine";

export const DRIFT_THRESHOLD_DAYS = 7;

export function isDriftEligible(driftDays: number | null): boolean {
  return driftDays !== null && driftDays >= DRIFT_THRESHOLD_DAYS;
}

export interface DriftCandidate {
  dedupeKey: string;
  entityType: "goal" | "project";
  title: string;
  driftDays: number;
  actionHref: string;
}

/**
 * Returns goals and projects with no activity for 7+ whole IST calendar days.
 */
export async function collectDriftCandidates(
  now = new Date(),
  client?: LifeOsServicePrismaClient,
): Promise<DriftCandidate[]> {
  const istDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

  const [goals, projects] = await Promise.all([
    listLifeOsGoals(undefined, client).catch(() => []),
    listWorkspaceProjects({ status: "active" }, client as never).catch(
      () => [],
    ),
  ]);

  const candidates: DriftCandidate[] = [];

  for (const goal of goals) {
    if (goal.status !== "active" && goal.status !== "on_track") continue;
    const drift = daysSinceLastActivity([goal.updatedAt], now);
    if (!isDriftEligible(drift) || drift === null) continue;
    candidates.push({
      dedupeKey: `goal_drift:${goal.id}:${istDate}`,
      entityType: "goal",
      title: stripInternalIds(goal.title),
      driftDays: drift,
      actionHref: "/admin/goals",
    });
  }

  for (const project of projects) {
    if (project.status !== "active" && project.status !== "planning") continue;
    const drift = daysSinceLastActivity([project.updatedAt], now);
    if (!isDriftEligible(drift) || drift === null) continue;
    candidates.push({
      dedupeKey: `project_drift:${project.id}:${istDate}`,
      entityType: "project",
      title: stripInternalIds(project.title),
      driftDays: drift,
      actionHref: "/admin/workspace",
    });
  }

  return candidates;
}
