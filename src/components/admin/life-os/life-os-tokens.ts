/**
 * @file life-os-tokens.ts
 * @description Token-driven styling mappings, deterministic IST date input conversion,
 *              Indian numeric formatting, and cycle-safe parent selectors for Life OS UIs.
 *              Uses CSS custom properties scoped to `.admin-command-deck` (zero hex literals).
 *
 * @responsibilities
 * - Map LifeArea `colorToken` values to `--color-gold`, `--color-arc`, `--color-emerald`,
 *   `--color-amber`, `--color-violet`, and `--color-rose`.
 * - Provide consistent labels and token styles for goal horizons, goal types, statuses,
 *   task statuses, priorities, and project statuses.
 * - Compute IST calendar day keys and `<input type="date">` values deterministically.
 *
 * @dependencies
 * - src/lib/ist-format.ts: formatNumberIN
 * - src/server/jarvis/life-os/life-os-schemas.ts: enum types
 * - src/server/jarvis/life-os/progress-engine.ts: getIstCalendarDayKey
 *
 * @usedBy
 * - src/components/admin/life-os/*
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { CSSProperties } from "react";
import { formatNumberIN } from "@/lib/ist-format";
import type {
  GoalHorizon,
  GoalStatus,
  GoalType,
  LifeAreaColorToken,
  NormalizedTaskStatus,
  WorkspaceProjectPriority,
  WorkspaceProjectStatus,
} from "@/server/jarvis/life-os/life-os-schemas";
import { getIstCalendarDayKey } from "@/server/jarvis/life-os/progress-engine";

export interface AreaTokenTheme {
  token: LifeAreaColorToken;
  label: string;
  cssVar: string;
  dotStyle: CSSProperties;
  badgeStyle: CSSProperties;
  activePillStyle: CSSProperties;
}

const AREA_COLOR_DEFS: Record<
  LifeAreaColorToken,
  { label: string; cssVar: string }
> = {
  gold: { label: "Primary", cssVar: "var(--cd-text)" },
  cyan: { label: "Slate", cssVar: "var(--cd-muted)" },
  emerald: { label: "Emerald", cssVar: "var(--cd-ok)" },
  amber: { label: "Neutral", cssVar: "var(--cd-text)" },
  violet: { label: "Muted", cssVar: "var(--cd-faint)" },
  rose: { label: "Crimson", cssVar: "var(--cd-bad)" },
};

export function getAreaColorTheme(token?: string | null): AreaTokenTheme {
  const safeToken: LifeAreaColorToken =
    token && token in AREA_COLOR_DEFS ? (token as LifeAreaColorToken) : "gold";
  const def = AREA_COLOR_DEFS[safeToken];

  return {
    token: safeToken,
    label: def.label,
    cssVar: def.cssVar,
    dotStyle: {
      backgroundColor: def.cssVar,
    },
    badgeStyle: {
      color: def.cssVar,
      borderColor: `color-mix(in srgb, ${def.cssVar} 38%, transparent)`,
      backgroundColor: `color-mix(in srgb, ${def.cssVar} 12%, transparent)`,
    },
    activePillStyle: {
      color: def.cssVar,
      borderColor: `color-mix(in srgb, ${def.cssVar} 58%, transparent)`,
      backgroundColor: `color-mix(in srgb, ${def.cssVar} 16%, transparent)`,
    },
  };
}

export const LIFE_AREA_ICON_OPTIONS = [
  { value: "compass", label: "Compass" },
  { value: "briefcase", label: "Briefcase" },
  { value: "wallet", label: "Wallet" },
  { value: "heart", label: "Health" },
  { value: "rocket", label: "Rocket" },
  { value: "book", label: "Learning" },
  { value: "sparkles", label: "Craft" },
  { value: "target", label: "Target" },
] as const;

export const HORIZON_TABS: ReadonlyArray<{
  value: "all" | GoalHorizon;
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "long", label: "Long-Term" },
  { value: "mid", label: "Mid-Term" },
  { value: "short", label: "Short-Term" },
];

export const HORIZON_LABELS: Record<string, string> = {
  long: "Long-Term",
  mid: "Mid-Term",
  short: "Short-Term",
};

export const GOAL_TYPE_LABELS: Record<GoalType | string, string> = {
  vision: "VISION",
  milestone: "MILESTONE",
  numeric: "NUMERIC",
  financial: "FINANCIAL",
  habit: "HABIT",
};

export const GOAL_STATUS_LABELS: Record<GoalStatus | string, string> = {
  active: "Active",
  on_track: "On Track",
  at_risk: "At Risk",
  paused: "Paused",
  completed: "Completed",
};

export const PROJECT_STATUS_META: Record<
  WorkspaceProjectStatus | string,
  { label: string; classes: string }
> = {
  planning: {
    label: "Planning",
    classes: "border-arc/40 bg-arc/10 text-arc",
  },
  active: {
    label: "Active",
    classes: "border-emerald/45 bg-emerald/15 text-emerald",
  },
  paused: {
    label: "Paused",
    classes: "border-line-strong bg-cd-surface-2 text-ink-soft",
  },
  completed: {
    label: "Done",
    classes: "border-line-strong bg-ink/10 text-ink",
  },
  archived: {
    label: "Archived",
    classes: "border-line bg-bg text-mute",
  },
};

export const TASK_STATUS_COLUMNS: ReadonlyArray<{
  status: NormalizedTaskStatus;
  label: string;
  shortLabel: string;
}> = [
  { status: "backlog", label: "Backlog", shortLabel: "Backlog" },
  { status: "todo", label: "To Do", shortLabel: "To Do" },
  { status: "in_progress", label: "In Progress", shortLabel: "In Progress" },
  { status: "completed", label: "Done", shortLabel: "Done" },
];

export const TASK_STATUS_BADGES: Record<
  NormalizedTaskStatus,
  { label: string; classes: string }
> = {
  backlog: {
    label: "Backlog",
    classes: "border-line bg-bg text-mute",
  },
  todo: {
    label: "To Do",
    classes: "border-arc/35 bg-arc/10 text-arc",
  },
  in_progress: {
    label: "In Progress",
    classes: "border-line-strong bg-cd-surface-2 text-ink",
  },
  completed: {
    label: "Done",
    classes: "border-emerald/40 bg-emerald/15 text-emerald",
  },
};

export const PRIORITY_META: Record<
  WorkspaceProjectPriority | string,
  { label: string; classes: string }
> = {
  urgent: {
    label: "Urgent",
    classes: "border-danger/50 bg-danger/15 text-danger",
  },
  high: {
    label: "High",
    classes: "border-line-strong bg-ink/10 text-ink font-semibold",
  },
  medium: {
    label: "Medium",
    classes: "border-line bg-cd-surface-2 text-ink-soft",
  },
  low: {
    label: "Low",
    classes: "border-line bg-bg text-mute",
  },
};

export function toIstDateInputValue(
  value: Date | string | null | undefined,
): string {
  return getIstCalendarDayKey(value) ?? "";
}

export function formatEstimatedMinutes(
  minutes: number | null | undefined,
): string {
  if (!minutes || minutes <= 0) return "0m";
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export function formatGoalMetricValue(
  value: number | null | undefined,
  unit: string | null | undefined,
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const cleanUnit = (unit ?? "").trim();
  if (cleanUnit.toUpperCase() === "INR" || cleanUnit === "₹") {
    return `₹${formatNumberIN(value)}`;
  }
  const formatted = Number.isInteger(value)
    ? formatNumberIN(value)
    : value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return cleanUnit ? `${formatted} ${cleanUnit}` : formatted;
}

export function formatDriftBadge(
  status: string,
  driftDays: number | null,
): { label: string; classes: string } {
  if (status === "completed") {
    return {
      label: "Completed",
      classes: "border-emerald/45 bg-emerald/15 text-emerald",
    };
  }
  if (status === "paused") {
    return {
      label: "Paused",
      classes: "border-line bg-bg text-mute",
    };
  }
  if (driftDays !== null && driftDays >= 7) {
    return {
      label: `Stalled ${driftDays}d`,
      classes: "border-line-strong bg-cd-surface-2 text-ink font-medium",
    };
  }
  if (status === "at_risk") {
    return {
      label: driftDays !== null ? `At Risk · ${driftDays}d` : "At Risk",
      classes: "border-danger/50 bg-danger/15 text-danger",
    };
  }
  if (driftDays === 0) {
    return {
      label: "On Track · today",
      classes: "border-emerald/45 bg-emerald/15 text-emerald",
    };
  }
  if (driftDays !== null) {
    return {
      label: `On Track · ${driftDays}d ago`,
      classes: "border-emerald/40 bg-emerald/10 text-emerald",
    };
  }
  return {
    label: "New · no activity",
    classes: "border-line bg-bg text-ink-soft",
  };
}

/**
 * Filters `allGoals` to candidates that can legally be assigned as the parent of `goalId`
 * (excluding the goal itself and all of its descendants).
 */
export function getEligibleParentGoals<
  T extends { id: string; parentGoalId: string | null },
>(goalId: string | null | undefined, allGoals: ReadonlyArray<T>): T[] {
  if (!goalId) return [...allGoals];

  const childrenByParent = new Map<string, string[]>();
  for (const g of allGoals) {
    if (!g.parentGoalId) continue;
    const list = childrenByParent.get(g.parentGoalId) ?? [];
    list.push(g.id);
    childrenByParent.set(g.parentGoalId, list);
  }

  const excluded = new Set<string>([goalId]);
  const queue = [goalId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!excluded.has(childId)) {
        excluded.add(childId);
        queue.push(childId);
      }
    }
  }

  return allGoals.filter((g) => !excluded.has(g.id));
}
