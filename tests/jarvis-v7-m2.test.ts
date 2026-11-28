/**
 * @file jarvis-v7-m2.test.ts
 * @description Database-free unit tests for JARVIS v7 Milestone 1 Life OS Core:
 *              Pure progress rollup engine (task status normalization, subtask-weighted
 *              project progress, numeric / financial savings & debt / milestone / habit / vision
 *              goal types, Asia/Kolkata drift day detection) and CRUD repository checks
 *              across all five new v7 Life OS models.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createLifeArea,
  createRecurringCommitment,
  createTaskSubtask,
  createWorkspaceProject,
  deleteLifeArea,
  listFinanceBudgets,
  listLifeAreas,
  listRecurringCommitments,
  listTaskSubtasks,
  listWorkspaceProjects,
  toggleTaskSubtask,
  updateLifeArea,
  updateWorkspaceProject,
  upsertFinanceBudget,
  type FinanceBudgetRecord,
  type LifeAreaRecord,
  type LifeOsPrismaClient,
  type RecurringCommitmentRecord,
  type TaskSubtaskRecord,
  type WorkspaceProjectRecord,
} from "../src/server/jarvis/life-os/life-os-repository";
import {
  computeGoalProgressPct,
  computeProjectProgressPct,
  computeTaskCompletionFraction,
  daysSinceLastActivity,
  normalizeTaskStatus,
} from "../src/server/jarvis/life-os/progress-engine";
import {
  createLifeOsGoal,
  createLifeOsProject,
  createTaskSubtaskForTask,
  createWorkspaceTask,
  deleteTaskSubtaskForTask,
  LifeOsError,
  listGoalsTree,
  listHydratedWorkspaceProjects,
  listWorkspaceTasks,
  updateLifeOsGoal,
  updateTaskSubtaskForTask,
  updateWorkspaceTask,
  wouldCreateGoalCycle,
  type LifeOsFinanceEntryRow,
  type LifeOsGoalRow,
  type LifeOsHabitLogRow,
  type LifeOsHabitRow,
  type LifeOsServicePrismaClient,
  type LifeOsTaskRow,
} from "../src/server/jarvis/life-os/life-os-service";

describe("JARVIS v7 Life OS — Pure Progress Engine", () => {
  it("normalizes legacy task status 'pending' to 'todo' without mutating rows", () => {
    assert.equal(normalizeTaskStatus("pending"), "todo");
    assert.equal(normalizeTaskStatus("todo"), "todo");
    assert.equal(normalizeTaskStatus("backlog"), "backlog");
    assert.equal(normalizeTaskStatus("in_progress"), "in_progress");
    assert.equal(normalizeTaskStatus("completed"), "completed");
    assert.equal(normalizeTaskStatus(null), "todo");
  });

  it("computes subtask-weighted project progress and treats empty projects as 0", () => {
    assert.equal(computeProjectProgressPct([]), 0);

    // Task with subtasks contributes completed / total regardless of pending status
    const singleLargeTask = {
      status: "pending",
      subtasks: [
        { isCompleted: true },
        { isCompleted: true },
        { isCompleted: false },
        { isCompleted: false },
      ],
    };
    assert.equal(computeTaskCompletionFraction(singleLargeTask), 0.5);
    assert.equal(computeProjectProgressPct([singleLargeTask]), 50);

    // Mix of subtask-weighted task (0.5) and completed task without subtasks (1) and pending task without subtasks (0)
    const mixed = computeProjectProgressPct([
      singleLargeTask,
      { status: "completed", subtasks: [] },
      { status: "pending" },
    ]);
    // (0.5 + 1 + 0) / 3 = 50%
    assert.equal(mixed, 50);
  });

  it("computes progress across numeric, savings financial, debt financial, milestone, habit, and vision goals", () => {
    // Numeric & savings financial
    assert.equal(
      computeGoalProgressPct({ goalType: "numeric", target: 100, current: 45 }),
      45,
    );
    assert.equal(
      computeGoalProgressPct({ goalType: "numeric", target: 0, current: 50 }),
      0,
    );
    assert.equal(
      computeGoalProgressPct({
        goalType: "financial",
        financialMode: "savings",
        target: 100000,
        current: 150000,
      }),
      100,
    );

    // Debt financial where current is remaining balance
    assert.equal(
      computeGoalProgressPct({
        goalType: "financial",
        kind: "loan_principal",
        target: 400000,
        current: 100000,
      }),
      75,
    );
    assert.equal(
      computeGoalProgressPct({
        goalType: "financial",
        financialMode: "debt",
        target: 100000,
        current: 0,
      }),
      100,
    );
    assert.equal(
      computeGoalProgressPct({
        goalType: "financial",
        financialMode: "debt",
        target: 100000,
        current: null,
      }),
      0,
    );

    // Milestone: average of linked project percents and direct task fractions
    assert.equal(
      computeGoalProgressPct({
        goalType: "milestone",
        projectPercents: [50],
        directTasks: [{ status: "completed" }, { status: "pending" }],
      }),
      50, // average of [50, 100, 0] = 50
    );
    assert.equal(computeGoalProgressPct({ goalType: "milestone" }), 0);

    // Habit: 30-day adherence clamped 0-100
    assert.equal(
      computeGoalProgressPct({ goalType: "habit", habitAdherencePct: 84 }),
      84,
    );
    assert.equal(
      computeGoalProgressPct({ goalType: "habit", habitAdherencePct: 120 }),
      100,
    );
    assert.equal(
      computeGoalProgressPct({ goalType: "habit", habitAdherencePct: -10 }),
      0,
    );

    // Vision: equal-weight average of child goal percents and linked project percents
    assert.equal(
      computeGoalProgressPct({
        id: "vision_1",
        goalType: "vision",
        childGoals: [
          { id: "g1", goalType: "numeric", target: 100, current: 80 },
          { id: "g2", goalType: "habit", habitAdherencePct: 40 },
        ],
        projects: [
          {
            tasks: [{ status: "completed" }, { status: "completed" }],
          },
        ],
      }),
      73, // avg(80, 40, 100) = 73.33 -> 73
    );
    assert.equal(computeGoalProgressPct({ goalType: "vision" }), 0);
  });

  it("computes whole Asia/Kolkata calendar days since last activity and returns null on empty input", () => {
    assert.equal(daysSinceLastActivity([]), null);
    assert.equal(daysSinceLastActivity([null, undefined]), null);

    // Reference: 2026-11-28 00:30 IST (which is 2026-11-27 19:00 UTC)
    const refNow = new Date("2026-11-27T19:00:00.000Z");

    // Activity at 2026-11-28 00:10 IST (2026-11-27 18:40 UTC) -> same IST day -> 0
    assert.equal(
      daysSinceLastActivity(["2026-11-27T18:40:00.000Z"], refNow),
      0,
    );

    // Activity at 2026-11-27 23:50 IST (2026-11-27 18:20 UTC) -> previous IST day -> 1
    assert.equal(
      daysSinceLastActivity(["2026-11-27T18:20:00.000Z"], refNow),
      1,
    );

    // Multiple activity timestamps picks latest
    assert.equal(
      daysSinceLastActivity(
        ["2026-11-10T10:00:00+05:30", "2026-11-21T23:45:00+05:30", null],
        refNow,
      ),
      7,
    );
  });
});

describe("JARVIS v7 Life OS — Repository CRUD & Zod Validation", () => {
  function makeMockLifeOsPrisma() {
    const areas: LifeAreaRecord[] = [];
    const projects: WorkspaceProjectRecord[] = [];
    const subtasks: TaskSubtaskRecord[] = [];
    const budgets: FinanceBudgetRecord[] = [];
    const commitments: RecurringCommitmentRecord[] = [];

    const client: LifeOsPrismaClient = {
      lifeArea: {
        findMany: async (args?: { where?: { isArchived?: boolean } }) =>
          args?.where?.isArchived === false
            ? areas.filter((a) => !a.isArchived)
            : [...areas],
        findUnique: async ({ where }) =>
          areas.find((a) =>
            where.id ? a.id === where.id : a.slug === where.slug,
          ) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: LifeAreaRecord = {
            id: `area_${areas.length + 1}`,
            slug: String(data.slug),
            name: String(data.name),
            icon: String(data.icon ?? "compass"),
            colorToken: String(data.colorToken ?? "gold"),
            description: (data.description as string | null) ?? null,
            sortOrder: Number(data.sortOrder ?? 0),
            isArchived: Boolean(data.isArchived ?? false),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          areas.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = areas.find((a) => a.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = areas.findIndex((a) => a.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return areas.splice(idx, 1)[0]!;
        },
      },
      workspaceProject: {
        findMany: async (args?: {
          where?: { status?: string; areaId?: string; goalId?: string };
        }) =>
          projects.filter((p) => {
            if (args?.where?.status && p.status !== args.where.status) {
              return false;
            }
            if (args?.where?.areaId && p.areaId !== args.where.areaId) {
              return false;
            }
            if (args?.where?.goalId && p.goalId !== args.where.goalId) {
              return false;
            }
            return true;
          }),
        findUnique: async ({ where }) =>
          projects.find((p) => p.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: WorkspaceProjectRecord = {
            id: `proj_${projects.length + 1}`,
            title: String(data.title),
            summary: (data.summary as string | null) ?? null,
            status: String(data.status ?? "active"),
            priority: String(data.priority ?? "medium"),
            targetDate: (data.targetDate as Date | null) ?? null,
            areaId: (data.areaId as string | null) ?? null,
            goalId: (data.goalId as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          projects.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = projects.find((p) => p.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = projects.findIndex((p) => p.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return projects.splice(idx, 1)[0]!;
        },
      },
      taskSubtask: {
        findMany: async (args?: { where?: { taskId?: string } }) =>
          args?.where?.taskId
            ? subtasks.filter((s) => s.taskId === args.where!.taskId)
            : [...subtasks],
        findUnique: async ({ where }) =>
          subtasks.find((s) => s.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: TaskSubtaskRecord = {
            id: `sub_${subtasks.length + 1}`,
            taskId: String(data.taskId),
            title: String(data.title),
            isCompleted: Boolean(data.isCompleted ?? false),
            sortOrder: Number(data.sortOrder ?? 0),
            createdAt: new Date(),
          };
          subtasks.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = subtasks.find((s) => s.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = subtasks.findIndex((s) => s.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return subtasks.splice(idx, 1)[0]!;
        },
      },
      financeBudget: {
        findMany: async () => [...budgets],
        findUnique: async ({ where }) =>
          budgets.find((b) =>
            where.id ? b.id === where.id : b.category === where.category,
          ) ?? null,
        upsert: async ({ where, create, update }) => {
          const existing = budgets.find((b) => b.category === where.category);
          if (existing) {
            Object.assign(existing, update);
            return existing;
          }
          const c = create as Record<string, unknown>;
          const row: FinanceBudgetRecord = {
            id: `bud_${budgets.length + 1}`,
            category: String(c.category),
            monthlyLimitPaise: Number(c.monthlyLimitPaise),
            isActive: Boolean(c.isActive ?? true),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          budgets.push(row);
          return row;
        },
        delete: async ({ where }) => {
          const idx = budgets.findIndex((b) =>
            where.id ? b.id === where.id : b.category === where.category,
          );
          if (idx === -1) throw new Error("Not found");
          return budgets.splice(idx, 1)[0]!;
        },
      },
      recurringCommitment: {
        findMany: async () => [...commitments],
        findUnique: async ({ where }) =>
          commitments.find((c) => c.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: RecurringCommitmentRecord = {
            id: `com_${commitments.length + 1}`,
            title: String(data.title),
            category: String(data.category),
            amountPaise: Number(data.amountPaise),
            dayOfMonth: Number(data.dayOfMonth),
            isActive: Boolean(data.isActive ?? true),
            note: (data.note as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          commitments.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = commitments.find((c) => c.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = commitments.findIndex((c) => c.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return commitments.splice(idx, 1)[0]!;
        },
      },
    };

    return { client };
  }

  it("supports validated CRUD across LifeArea, WorkspaceProject, TaskSubtask, FinanceBudget, and RecurringCommitment", async () => {
    const { client } = makeMockLifeOsPrisma();

    const area = await createLifeArea(
      { name: "Career & AI", colorToken: "cyan" },
      client,
    );
    assert.equal(area.slug, "career-ai");
    assert.equal((await listLifeAreas({}, client)).length, 1);
    await updateLifeArea(area.id, { sortOrder: 2 }, client);
    assert.equal((await listLifeAreas({}, client))[0]!.sortOrder, 2);

    const project = await createWorkspaceProject(
      {
        title: "JARVIS v7 OS",
        areaId: area.id,
        priority: "high",
        targetDate: "2026-12-15",
      },
      client,
    );
    assert.equal(project.areaId, area.id);
    assert.ok(project.targetDate instanceof Date);
    await updateWorkspaceProject(project.id, { status: "completed" }, client);
    assert.equal(
      (await listWorkspaceProjects({ status: "completed" }, client)).length,
      1,
    );

    const subtask = await createTaskSubtask(
      { taskId: "task_1", title: "Write formatter tests" },
      client,
    );
    assert.equal(subtask.isCompleted, false);
    const toggled = await toggleTaskSubtask(subtask.id, undefined, client);
    assert.equal(toggled.isCompleted, true);
    assert.equal((await listTaskSubtasks("task_1", client)).length, 1);

    const budget = await upsertFinanceBudget(
      { category: "Food & Diet", monthlyLimitPaise: 1200000 },
      client,
    );
    assert.equal(budget.monthlyLimitPaise, 1200000);
    await upsertFinanceBudget(
      { category: "Food & Diet", monthlyLimitPaise: 1500000 },
      client,
    );
    assert.equal((await listFinanceBudgets({}, client)).length, 1);
    assert.equal(
      (await listFinanceBudgets({}, client))[0]!.monthlyLimitPaise,
      1500000,
    );

    const commitment = await createRecurringCommitment(
      {
        title: "Education Loan EMI",
        category: "Loan",
        amountPaise: 2500000,
        dayOfMonth: 5,
      },
      client,
    );
    assert.equal(commitment.dayOfMonth, 5);
    assert.equal((await listRecurringCommitments({}, client)).length, 1);

    // Rejects invalid inputs cleanly
    await assert.rejects(() =>
      createLifeArea({ name: "Invalid", colorToken: "neon" as never }, client),
    );
    await assert.rejects(() =>
      upsertFinanceBudget({ category: "Food", monthlyLimitPaise: -50 }, client),
    );
    await assert.rejects(() =>
      createRecurringCommitment(
        {
          title: "Bad day",
          category: "Loan",
          amountPaise: 1000,
          dayOfMonth: 32,
        },
        client,
      ),
    );

    await deleteLifeArea(area.id, client);
    assert.equal((await listLifeAreas({}, client)).length, 0);
  });
});

describe("JARVIS v7 Milestone 2 — Life OS Service, Rollup Tree, Cycle Guards & Task Normalization", () => {
  function makeMockServicePrisma(seed?: {
    goals?: LifeOsGoalRow[];
    tasks?: LifeOsTaskRow[];
    habits?: LifeOsHabitRow[];
    habitLogs?: LifeOsHabitLogRow[];
    financeEntries?: LifeOsFinanceEntryRow[];
  }) {
    let seq = 1;
    const areas: LifeAreaRecord[] = [];
    const goals: LifeOsGoalRow[] = [...(seed?.goals ?? [])];
    const projects: WorkspaceProjectRecord[] = [];
    const tasks: LifeOsTaskRow[] = [...(seed?.tasks ?? [])];
    const subtasks: TaskSubtaskRecord[] = [];
    const habits: LifeOsHabitRow[] = [...(seed?.habits ?? [])];
    const habitLogs: LifeOsHabitLogRow[] = [...(seed?.habitLogs ?? [])];
    const financeEntries: LifeOsFinanceEntryRow[] = [
      ...(seed?.financeEntries ?? []),
    ];

    const client: LifeOsServicePrismaClient = {
      lifeArea: {
        findMany: async (args?: { where?: { isArchived?: boolean } }) =>
          args?.where?.isArchived === false
            ? areas.filter((a) => !a.isArchived)
            : [...areas],
        findUnique: async ({ where }) =>
          areas.find((a) =>
            where.id ? a.id === where.id : a.slug === where.slug,
          ) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: LifeAreaRecord = {
            id: `area_${seq++}`,
            slug: String(data.slug),
            name: String(data.name),
            icon: String(data.icon ?? "compass"),
            colorToken: String(data.colorToken ?? "gold"),
            description: (data.description as string | null) ?? null,
            sortOrder: Number(data.sortOrder ?? 0),
            isArchived: Boolean(data.isArchived ?? false),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          areas.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = areas.find((a) => a.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = areas.findIndex((a) => a.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return areas.splice(idx, 1)[0]!;
        },
      },
      lifeGoal: {
        findMany: async () => [...goals],
        findUnique: async ({ where }) =>
          goals.find((g) => g.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: LifeOsGoalRow = {
            id: `goal_${seq++}`,
            title: String(data.title),
            kind: String(data.kind),
            target: (data.target as number | null) ?? null,
            current: (data.current as number | null) ?? null,
            unit: (data.unit as string | null) ?? null,
            note: (data.note as string | null) ?? null,
            horizon: String(data.horizon ?? "short"),
            goalType: String(data.goalType ?? "numeric"),
            status: String(data.status ?? "active"),
            targetDate: (data.targetDate as Date | null) ?? null,
            areaId: (data.areaId as string | null) ?? null,
            parentGoalId: (data.parentGoalId as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          goals.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = goals.find((g) => g.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = goals.findIndex((g) => g.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return goals.splice(idx, 1)[0]!;
        },
      },
      workspaceProject: {
        findMany: async (args?: {
          where?: { status?: string; areaId?: string; goalId?: string };
        }) =>
          projects.filter((p) => {
            if (args?.where?.status && p.status !== args.where.status) {
              return false;
            }
            if (args?.where?.areaId && p.areaId !== args.where.areaId) {
              return false;
            }
            if (args?.where?.goalId && p.goalId !== args.where.goalId) {
              return false;
            }
            return true;
          }),
        findUnique: async ({ where }) =>
          projects.find((p) => p.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: WorkspaceProjectRecord = {
            id: `proj_${seq++}`,
            title: String(data.title),
            summary: (data.summary as string | null) ?? null,
            status: String(data.status ?? "active"),
            priority: String(data.priority ?? "medium"),
            targetDate: (data.targetDate as Date | null) ?? null,
            areaId: (data.areaId as string | null) ?? null,
            goalId: (data.goalId as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          projects.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = projects.find((p) => p.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = projects.findIndex((p) => p.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return projects.splice(idx, 1)[0]!;
        },
      },
      jarvisTask: {
        findMany: async () => [...tasks],
        findUnique: async ({ where }) =>
          tasks.find((t) => t.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: LifeOsTaskRow = {
            id: `task_${seq++}`,
            title: String(data.title),
            description: (data.description as string | null) ?? null,
            status: String(data.status ?? "todo"),
            priority: String(data.priority ?? "medium"),
            projectTag: String(data.projectTag ?? "personal"),
            dueDate: (data.dueDate as Date | null) ?? null,
            estimatedMinutes: (data.estimatedMinutes as number | null) ?? null,
            workspaceProjectId:
              (data.workspaceProjectId as string | null) ?? null,
            goalId: (data.goalId as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          tasks.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = tasks.find((t) => t.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = tasks.findIndex((t) => t.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return tasks.splice(idx, 1)[0]!;
        },
      },
      taskSubtask: {
        findMany: async (args?: { where?: { taskId?: string } }) =>
          args?.where?.taskId
            ? subtasks.filter((s) => s.taskId === args.where!.taskId)
            : [...subtasks],
        findUnique: async ({ where }) =>
          subtasks.find((s) => s.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: TaskSubtaskRecord = {
            id: `sub_${seq++}`,
            taskId: String(data.taskId),
            title: String(data.title),
            isCompleted: Boolean(data.isCompleted ?? false),
            sortOrder: Number(data.sortOrder ?? 0),
            createdAt: new Date(),
          };
          subtasks.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = subtasks.find((s) => s.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
        delete: async ({ where }) => {
          const idx = subtasks.findIndex((s) => s.id === where.id);
          if (idx === -1) throw new Error("Not found");
          return subtasks.splice(idx, 1)[0]!;
        },
      },
      habitDefinition: {
        findMany: async () => [...habits],
      },
      habitLog: {
        findMany: async () => [...habitLogs],
      },
      financeEntry: {
        findMany: async () => [...financeEntries],
      },
    };

    return { client, areas, goals, projects, tasks, subtasks };
  }

  it("enforces kind:'custom' on new goals, builds nested rollup tree, and rejects parent/descendant cycles", async () => {
    const { client } = makeMockServicePrisma();
    const area = await createLifeArea(
      { name: "Career", colorToken: "cyan" },
      client,
    );

    const vision = await createLifeOsGoal(
      {
        title: "Staff AI Engineer",
        horizon: "long",
        goalType: "vision",
        areaId: area.id,
      },
      client,
    );
    assert.equal(vision.kind, "custom");

    const milestone = await createLifeOsGoal(
      {
        title: "Ship Life OS Portfolio",
        horizon: "short",
        goalType: "milestone",
        areaId: area.id,
        parentGoalId: vision.id,
      },
      client,
    );
    assert.equal(milestone.kind, "custom");

    const grandchild = await createLifeOsGoal(
      {
        title: "Polish Kanban & Drawers",
        horizon: "short",
        goalType: "numeric",
        target: 100,
        current: 50,
        parentGoalId: milestone.id,
      },
      client,
    );

    // Rejects self-parenting and nesting under a descendant
    assert.equal(
      wouldCreateGoalCycle(vision.id, grandchild.id, [
        vision,
        milestone,
        grandchild,
      ]),
      true,
    );
    await assert.rejects(
      () => updateLifeOsGoal(vision.id, { parentGoalId: vision.id }, client),
      (err: unknown) => err instanceof LifeOsError && err.status === 400,
    );
    await assert.rejects(
      () =>
        updateLifeOsGoal(vision.id, { parentGoalId: grandchild.id }, client),
      (err: unknown) => err instanceof LifeOsError && err.status === 400,
    );

    // Attach project with 1 completed task and 1 todo task -> 50% project -> 50% milestone -> 50% vision
    const proj = await createLifeOsProject(
      {
        title: "Life OS Backend",
        areaId: area.id,
        goalId: milestone.id,
      },
      client,
    );
    await createWorkspaceTask(
      {
        title: "API Routes",
        status: "completed",
        workspaceProjectId: proj.id,
      },
      client,
    );
    await createWorkspaceTask(
      {
        title: "UI Polish",
        status: "todo",
        workspaceProjectId: proj.id,
      },
      client,
    );

    const refNow = new Date();
    const tree = await listGoalsTree({ now: refNow }, client);
    assert.equal(tree.goals.length, 1);
    const root = tree.goals[0]!;
    assert.equal(root.title, "Staff AI Engineer");
    assert.equal(root.progressPct, 50);
    assert.equal(root.driftDays, 0);
    assert.equal(root.childGoals.length, 1);
    assert.equal(root.childGoals[0]!.projects.length, 1);
    assert.equal(root.childGoals[0]!.projects[0]!.progressPct, 50);
  });

  it("preserves legacy pending rows on non-status edits, accepts pending alias on writes, and updates project progress on subtask toggle", async () => {
    const legacyTask: LifeOsTaskRow = {
      id: "task_legacy",
      title: "Legacy v6 task",
      description: null,
      status: "pending",
      priority: "medium",
      projectTag: "personal",
      dueDate: null,
      estimatedMinutes: 25,
      workspaceProjectId: null,
      goalId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { client, tasks } = makeMockServicePrisma({ tasks: [legacyTask] });

    // Reading normalizes pending -> todo without rewriting DB row
    const initialTasks = await listWorkspaceTasks({}, client);
    assert.equal(initialTasks[0]!.status, "todo");
    assert.equal(initialTasks[0]!.storedStatus, "pending");

    // Non-status edit preserves DB "pending"
    await updateWorkspaceTask(
      legacyTask.id,
      { title: "Legacy v6 task updated" },
      client,
    );
    assert.equal(tasks[0]!.status, "pending");

    // Writing "pending" explicitly aliases to "todo"
    const aliased = await createWorkspaceTask(
      { title: "Aliased write", status: "pending" },
      client,
    );
    assert.equal(aliased.status, "todo");
    assert.equal(aliased.storedStatus, "todo");

    // Project + Task + Subtasks rollup
    const project = await createLifeOsProject(
      { title: "Subtask Project" },
      client,
    );
    const task = await createWorkspaceTask(
      {
        title: "Build drawers",
        status: "in_progress",
        workspaceProjectId: project.id,
      },
      client,
    );
    const sub1 = await createTaskSubtaskForTask(
      task.id,
      { title: "Goal drawer" },
      client,
    );
    const sub2 = await createTaskSubtaskForTask(
      task.id,
      { title: "Task drawer" },
      client,
    );

    await updateTaskSubtaskForTask(task.id, sub1.id, { toggle: true }, client);
    let hydratedProjects = await listHydratedWorkspaceProjects({}, client);
    assert.equal(hydratedProjects[0]!.progressPct, 50);

    await deleteTaskSubtaskForTask(task.id, sub2.id, client);
    hydratedProjects = await listHydratedWorkspaceProjects({}, client);
    assert.equal(hydratedProjects[0]!.progressPct, 100);
  });
});
