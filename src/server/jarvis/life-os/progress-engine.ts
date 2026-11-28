/**
 * @file progress-engine.ts
 * @description Pure, deterministic progress rollup and Asia/Kolkata drift-detection engine
 *              for JARVIS v7 Life OS (Tasks, Subtasks, WorkspaceProjects, and typed LifeGoals).
 *              Contains zero database or I/O imports.
 *
 * @responsibilities
 * - Normalize legacy `JarvisTask.status` (`"pending"` -> `"todo"`) cleanly in memory.
 * - Compute subtask-weighted task completion fractions and project completion percentages.
 * - Compute goal progress percentages across `numeric`, `financial` (savings & debt),
 *   `milestone`, `habit`, and `vision` goal types.
 * - Compute whole Asia/Kolkata calendar days since the most recent activity timestamp.
 *
 * @dependencies
 * - src/server/jarvis/life-os/life-os-schemas.ts: NormalizedTaskStatus, GoalType
 *
 * @usedBy
 * - tests/jarvis-v7-m2.test.ts
 * - Future Life OS API routes, Goal Architect, and Drift Radar (Milestones 2–4)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { GoalType, NormalizedTaskStatus } from "./life-os-schemas";

const MS_PER_DAY = 86_400_000;
const DEBT_GOAL_KIND_RE = /^(loan_principal|debt|loan)$/i;

export interface ProgressSubtaskInput {
  isCompleted: boolean;
}

export interface ProgressTaskInput {
  status: string;
  subtasks?: ReadonlyArray<ProgressSubtaskInput> | null;
}

export interface ProgressProjectInput {
  tasks: ReadonlyArray<ProgressTaskInput>;
}

export interface ProgressGoalInput {
  id?: string;
  goalType: GoalType | string;
  kind?: string | null;
  target?: number | null;
  current?: number | null;
  financialMode?: "savings" | "debt";
  habitAdherencePct?: number | null;
  projectPercents?: ReadonlyArray<number>;
  projects?: ReadonlyArray<ProgressProjectInput>;
  directTasks?: ReadonlyArray<ProgressTaskInput>;
  childGoalPercents?: ReadonlyArray<number>;
  childGoals?: ReadonlyArray<ProgressGoalInput>;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Normalizes stored `JarvisTask.status` (`"pending"` -> `"todo"`) without mutating DB rows.
 */
export function normalizeTaskStatus(
  status: string | null | undefined,
): NormalizedTaskStatus {
  const clean = (status ?? "").trim().toLowerCase();
  if (clean === "backlog") return "backlog";
  if (clean === "in_progress" || clean === "in-progress") {
    return "in_progress";
  }
  if (clean === "completed" || clean === "done") return "completed";
  return "todo";
}

/**
 * Computes completion fraction `[0, 1]` for a single task:
 * - Tasks with subtasks contribute `completed / total`.
 * - Tasks without subtasks contribute `1` only when status is `"completed"`, else `0`.
 */
export function computeTaskCompletionFraction(task: ProgressTaskInput): number {
  const subtasks = task.subtasks ?? [];
  if (subtasks.length > 0) {
    const completed = subtasks.filter((s) => Boolean(s.isCompleted)).length;
    return Math.max(0, Math.min(1, completed / subtasks.length));
  }
  return normalizeTaskStatus(task.status) === "completed" ? 1 : 0;
}

/**
 * Computes rounded `0–100` completion percentage for a WorkspaceProject from its tasks.
 * Empty projects return `0`.
 */
export function computeProjectProgressPct(
  tasks: ReadonlyArray<ProgressTaskInput>,
): number {
  if (!tasks || tasks.length === 0) return 0;
  const totalFraction = tasks.reduce(
    (sum, task) => sum + computeTaskCompletionFraction(task),
    0,
  );
  return clampPct((totalFraction / tasks.length) * 100);
}

/**
 * Computes rounded `0–100` completion percentage for any typed LifeGoal:
 * - `numeric` & savings `financial`: `min(100, current / target * 100)` (`0` if target <= 0 or missing)
 * - debt `financial` (`financialMode: "debt"` or `kind` in `loan_principal`/`debt`/`loan`): `min(100, (target - current) / target * 100)`
 * - `milestone`: average of linked project percents and direct task fractions
 * - `habit`: supplied 30-day adherence rate clamped `0–100`
 * - `vision`: equal-weight average of child goal percents and linked project percents
 */
export function computeGoalProgressPct(
  goal: ProgressGoalInput,
  visited: Set<string> = new Set(),
): number {
  if (goal.id) {
    if (visited.has(goal.id)) return 0;
    visited = new Set(visited);
    visited.add(goal.id);
  }

  const goalType = (goal.goalType ?? "numeric").trim().toLowerCase();

  if (goalType === "habit") {
    const rate = goal.habitAdherencePct;
    if (rate == null || !Number.isFinite(rate)) return 0;
    return clampPct(rate);
  }

  if (goalType === "numeric" || goalType === "financial") {
    const target = goal.target;
    if (target == null || !Number.isFinite(target) || target <= 0) {
      return 0;
    }

    const isDebt =
      goal.financialMode === "debt" ||
      (goalType === "financial" &&
        goal.financialMode !== "savings" &&
        Boolean(goal.kind && DEBT_GOAL_KIND_RE.test(goal.kind.trim())));

    const current = goal.current;
    if (current == null || !Number.isFinite(current)) {
      return 0;
    }

    if (isDebt) {
      const paidRatio = (target - current) / target;
      return clampPct(paidRatio * 100);
    }

    if (current <= 0) return 0;
    return clampPct((current / target) * 100);
  }

  if (goalType === "milestone") {
    const samples: number[] = [];
    for (const pct of goal.projectPercents ?? []) {
      samples.push(clampPct(pct));
    }
    for (const proj of goal.projects ?? []) {
      samples.push(computeProjectProgressPct(proj.tasks));
    }
    for (const task of goal.directTasks ?? []) {
      samples.push(computeTaskCompletionFraction(task) * 100);
    }
    if (samples.length === 0) return 0;
    const sum = samples.reduce((acc, v) => acc + v, 0);
    return clampPct(sum / samples.length);
  }

  if (goalType === "vision") {
    const samples: number[] = [];
    for (const pct of goal.childGoalPercents ?? []) {
      samples.push(clampPct(pct));
    }
    for (const child of goal.childGoals ?? []) {
      samples.push(computeGoalProgressPct(child, visited));
    }
    for (const pct of goal.projectPercents ?? []) {
      samples.push(clampPct(pct));
    }
    for (const proj of goal.projects ?? []) {
      samples.push(computeProjectProgressPct(proj.tasks));
    }
    if (samples.length === 0) return 0;
    const sum = samples.reduce((acc, v) => acc + v, 0);
    return clampPct(sum / samples.length);
  }

  return 0;
}

/**
 * Formats a Date or ISO timestamp into an Asia/Kolkata `YYYY-MM-DD` calendar key.
 */
export function getIstCalendarDayKey(
  value: Date | string | null | undefined,
): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function istDayKeyToEpochDayMs(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map((part) => Number.parseInt(part, 10));
  return Date.UTC(y!, m! - 1, d!);
}

/**
 * Computes whole Asia/Kolkata calendar days elapsed since the latest activity timestamp
 * (task completion, habit log, or ledger timestamp). Returns `null` when there is no activity.
 */
export function daysSinceLastActivity(
  activityTimestamps: ReadonlyArray<Date | string | null | undefined>,
  referenceNow: Date = new Date(),
): number | null {
  const refKey = getIstCalendarDayKey(referenceNow);
  if (!refKey) return null;

  let latestMs: number | null = null;
  for (const ts of activityTimestamps) {
    if (ts == null) continue;
    const date = ts instanceof Date ? ts : new Date(ts);
    const ms = date.getTime();
    if (Number.isNaN(ms)) continue;
    if (latestMs === null || ms > latestMs) {
      latestMs = ms;
    }
  }

  if (latestMs === null) return null;

  const latestKey = getIstCalendarDayKey(new Date(latestMs));
  if (!latestKey) return null;

  const diffDays = Math.round(
    (istDayKeyToEpochDayMs(refKey) - istDayKeyToEpochDayMs(latestKey)) /
      MS_PER_DAY,
  );
  return Math.max(0, diffDays);
}
