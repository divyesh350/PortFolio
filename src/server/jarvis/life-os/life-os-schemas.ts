/**
 * @file life-os-schemas.ts
 * @description Zod validation schemas and structural enums for the JARVIS v7
 *              Second Brain Life OS models (LifeArea, WorkspaceProject, TaskSubtask,
 *              FinanceBudget, RecurringCommitment) and normalized task/goal states.
 *
 * @responsibilities
 * - Validate CRUD inputs for all five v7 Life OS models.
 * - Export canonical domain enum tuples for goal horizons, goal types, project statuses,
 *   area colors, habit cadences, and normalized task statuses.
 *
 * @dependencies
 * - zod: Strict runtime schema validation
 *
 * @usedBy
 * - src/server/jarvis/life-os/life-os-repository.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { z } from "zod";
import { PROJECT_TAGS } from "../categories";

export const LIFE_AREA_COLOR_TOKENS = [
  "gold",
  "cyan",
  "emerald",
  "amber",
  "violet",
  "rose",
] as const;
export type LifeAreaColorToken = (typeof LIFE_AREA_COLOR_TOKENS)[number];

export const WORKSPACE_PROJECT_STATUSES = [
  "planning",
  "active",
  "paused",
  "completed",
  "archived",
] as const;
export type WorkspaceProjectStatus =
  (typeof WORKSPACE_PROJECT_STATUSES)[number];

export const WORKSPACE_PROJECT_PRIORITIES = [
  "low",
  "medium",
  "high",
  "urgent",
] as const;
export type WorkspaceProjectPriority =
  (typeof WORKSPACE_PROJECT_PRIORITIES)[number];

export const GOAL_HORIZONS = ["long", "mid", "short"] as const;
export type GoalHorizon = (typeof GOAL_HORIZONS)[number];

export const GOAL_TYPES = [
  "vision",
  "milestone",
  "numeric",
  "financial",
  "habit",
] as const;
export type GoalType = (typeof GOAL_TYPES)[number];

export const GOAL_STATUSES = [
  "active",
  "on_track",
  "at_risk",
  "paused",
  "completed",
] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const NORMALIZED_TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "completed",
] as const;
export type NormalizedTaskStatus = (typeof NORMALIZED_TASK_STATUSES)[number];

export const TASK_WRITE_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "completed",
  "pending",
] as const;
export type TaskWriteStatus = (typeof TASK_WRITE_STATUSES)[number];

export const HABIT_CADENCES = ["daily", "weekdays", "custom"] as const;
export type HabitCadence = (typeof HABIT_CADENCES)[number];

export const HABIT_SHORT_DAYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type HabitShortDay = (typeof HABIT_SHORT_DAYS)[number];

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyLifeAreaName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export const createLifeAreaSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_RE, "Area slug must be lowercase kebab-case.")
    .max(60)
    .optional(),
  name: z.string().trim().min(1, "Area name is required.").max(80),
  icon: z.string().trim().min(1).max(40).default("compass"),
  colorToken: z.enum(LIFE_AREA_COLOR_TOKENS).default("gold"),
  description: z.string().trim().max(400).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  isArchived: z.boolean().default(false),
});

export const updateLifeAreaSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(SLUG_RE, "Area slug must be lowercase kebab-case.")
      .max(60)
      .optional(),
    name: z.string().trim().min(1).max(80).optional(),
    icon: z.string().trim().min(1).max(40).optional(),
    colorToken: z.enum(LIFE_AREA_COLOR_TOKENS).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    isArchived: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one LifeArea field must be updated.",
  });

const optionalDateInputSchema = z
  .union([z.date(), z.string().trim().min(1)])
  .nullable()
  .optional();

export const createWorkspaceProjectSchema = z.object({
  title: z.string().trim().min(1, "Project title is required.").max(140),
  summary: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(WORKSPACE_PROJECT_STATUSES).default("active"),
  priority: z.enum(WORKSPACE_PROJECT_PRIORITIES).default("medium"),
  targetDate: optionalDateInputSchema,
  areaId: z.string().trim().min(1).nullable().optional(),
  goalId: z.string().trim().min(1).nullable().optional(),
});

export const updateWorkspaceProjectSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    summary: z.string().trim().max(1000).nullable().optional(),
    status: z.enum(WORKSPACE_PROJECT_STATUSES).optional(),
    priority: z.enum(WORKSPACE_PROJECT_PRIORITIES).optional(),
    targetDate: optionalDateInputSchema,
    areaId: z.string().trim().min(1).nullable().optional(),
    goalId: z.string().trim().min(1).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one WorkspaceProject field must be updated.",
  });

export const createTaskSubtaskSchema = z.object({
  taskId: z.string().trim().min(1, "taskId is required."),
  title: z.string().trim().min(1, "Subtask title is required.").max(200),
  isCompleted: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10000).default(0),
});

export const updateTaskSubtaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    isCompleted: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one TaskSubtask field must be updated.",
  });

export const upsertFinanceBudgetSchema = z.object({
  category: z.string().trim().min(1, "Budget category is required.").max(60),
  monthlyLimitPaise: z
    .number()
    .int()
    .positive("Monthly limit in paise must be positive."),
  isActive: z.boolean().default(true),
});

export const createRecurringCommitmentSchema = z.object({
  title: z.string().trim().min(1, "Commitment title is required.").max(120),
  category: z
    .string()
    .trim()
    .min(1, "Commitment category is required.")
    .max(60),
  amountPaise: z.number().int().positive("Amount in paise must be positive."),
  dayOfMonth: z.number().int().min(1).max(31),
  isActive: z.boolean().default(true),
  note: z.string().trim().max(400).nullable().optional(),
});

export const updateRecurringCommitmentSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().min(1).max(60).optional(),
    amountPaise: z.number().int().positive().optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    isActive: z.boolean().optional(),
    note: z.string().trim().max(400).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one RecurringCommitment field must be updated.",
  });

export const createLifeGoalSchema = z.object({
  title: z.string().trim().min(1, "Goal title is required.").max(160),
  horizon: z.enum(GOAL_HORIZONS).default("short"),
  goalType: z.enum(GOAL_TYPES).default("numeric"),
  status: z.enum(GOAL_STATUSES).default("active"),
  target: z.number().finite().nullable().optional(),
  current: z.number().finite().nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  targetDate: optionalDateInputSchema,
  areaId: z.string().trim().min(1).nullable().optional(),
  parentGoalId: z.string().trim().min(1).nullable().optional(),
});

export const updateLifeGoalSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Goal title is required.")
      .max(160)
      .optional(),
    horizon: z.enum(GOAL_HORIZONS).optional(),
    goalType: z.enum(GOAL_TYPES).optional(),
    status: z.enum(GOAL_STATUSES).optional(),
    target: z.number().finite().nullable().optional(),
    current: z.number().finite().nullable().optional(),
    unit: z.string().trim().max(40).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    targetDate: optionalDateInputSchema,
    areaId: z.string().trim().min(1).nullable().optional(),
    parentGoalId: z.string().trim().min(1).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one LifeGoal field must be updated.",
  });

export const createWorkspaceTaskSchema = z.object({
  title: z.string().trim().min(1, "Task title is required.").max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  status: z.enum(TASK_WRITE_STATUSES).default("todo"),
  priority: z.enum(WORKSPACE_PROJECT_PRIORITIES).default("medium"),
  projectTag: z.enum(PROJECT_TAGS).default("personal"),
  dueDate: optionalDateInputSchema,
  estimatedMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  workspaceProjectId: z.string().trim().min(1).nullable().optional(),
  goalId: z.string().trim().min(1).nullable().optional(),
  subtasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        isCompleted: z.boolean().default(false),
      }),
    )
    .max(50)
    .optional(),
});

export const updateWorkspaceTaskSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Task title is required.")
      .max(200)
      .optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    status: z.enum(TASK_WRITE_STATUSES).optional(),
    priority: z.enum(WORKSPACE_PROJECT_PRIORITIES).optional(),
    projectTag: z.enum(PROJECT_TAGS).optional(),
    dueDate: optionalDateInputSchema,
    estimatedMinutes: z.number().int().min(1).max(1440).nullable().optional(),
    workspaceProjectId: z.string().trim().min(1).nullable().optional(),
    goalId: z.string().trim().min(1).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one Task field must be updated.",
  });

export type CreateLifeAreaInput = z.input<typeof createLifeAreaSchema>;
export type UpdateLifeAreaInput = z.input<typeof updateLifeAreaSchema>;
export type CreateWorkspaceProjectInput = z.input<
  typeof createWorkspaceProjectSchema
>;
export type UpdateWorkspaceProjectInput = z.input<
  typeof updateWorkspaceProjectSchema
>;
export type CreateTaskSubtaskInput = z.input<typeof createTaskSubtaskSchema>;
export type UpdateTaskSubtaskInput = z.input<typeof updateTaskSubtaskSchema>;
export type UpsertFinanceBudgetInput = z.input<
  typeof upsertFinanceBudgetSchema
>;
export type CreateRecurringCommitmentInput = z.input<
  typeof createRecurringCommitmentSchema
>;
export type UpdateRecurringCommitmentInput = z.input<
  typeof updateRecurringCommitmentSchema
>;
export type CreateLifeGoalInput = z.input<typeof createLifeGoalSchema>;
export type UpdateLifeGoalInput = z.input<typeof updateLifeGoalSchema>;
export type CreateWorkspaceTaskInput = z.input<
  typeof createWorkspaceTaskSchema
>;
export type UpdateWorkspaceTaskInput = z.input<
  typeof updateWorkspaceTaskSchema
>;

export const createLifeOsHabitSchema = z.object({
  name: z.string().trim().min(1, "Habit name is required.").max(100),
  description: z.string().trim().max(400).nullable().optional(),
  cadence: z.enum(HABIT_CADENCES).default("daily"),
  scheduledDays: z.array(z.string().trim().min(1)).max(7).default([]),
  targetPerWeek: z.number().int().min(1).max(7).optional(),
  areaId: z.string().trim().min(1).nullable().optional(),
  goalId: z.string().trim().min(1).nullable().optional(),
  isActive: z.boolean().default(true),
});

export const updateLifeOsHabitSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Habit name is required.")
      .max(100)
      .optional(),
    description: z.string().trim().max(400).nullable().optional(),
    cadence: z.enum(HABIT_CADENCES).optional(),
    scheduledDays: z.array(z.string().trim().min(1)).max(7).optional(),
    targetPerWeek: z.number().int().min(1).max(7).optional(),
    areaId: z.string().trim().min(1).nullable().optional(),
    goalId: z.string().trim().min(1).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one Habit field must be updated.",
  });

export const logHabitCellSchema = z.object({
  dateKey: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date key must be YYYY-MM-DD."),
  completed: z.boolean(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export type CreateLifeOsHabitInput = z.input<typeof createLifeOsHabitSchema>;
export type UpdateLifeOsHabitInput = z.input<typeof updateLifeOsHabitSchema>;
export type LogHabitCellInput = z.input<typeof logHabitCellSchema>;
