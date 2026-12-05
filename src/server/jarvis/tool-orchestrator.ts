/**
 * @file tool-orchestrator.ts
 * @description Autonomous tool calling loop for JARVIS co-pilot.
 *              Gates money writes and goal modifications through JarvisProposal,
 *              handles structured askUser questions with option buttons,
 *              and executes immediate chat tasks/reminders/defined habits.
 *
 * @responsibilities
 * - Execute bounded multi-hop tool loop (max 4 iterations).
 * - Queue proposals for logExpense, logLoanPayment, and existing goal changes.
 * - Return structured askUser question + 2-5 option labels to clients without writing goals.
 * - Save initial unset LifeGoal / HabitDefinition / ScheduleWindow only after user input.
 * - Support injectable Prisma and LLM completion implementations for unit tests.
 *
 * @dependencies
 * - src/server/jarvis/llm-router.ts: LLM completion engine
 * - src/server/jarvis/tool-definitions.ts: Schemas and Zod parsers
 * - src/server/jarvis/proposal-repository.ts: Proposal queueing
 * - src/server/jarvis/profile-repository.ts: LifeGoal, HabitDefinition, ScheduleWindow
 * - src/server/jarvis/finance-repository.ts: Finance summary reads
 * - src/server/jarvis/habit-repository.ts: Habit logging & streaks
 * - src/server/jarvis/task-repository.ts: Task mutations
 * - src/server/jarvis/job-repository.ts: Job application tracking
 * - src/server/jarvis/reminder-repository.ts: Reminder mutations
 * - src/server/jarvis/money.ts: INR formatting
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  buildHabitActionChips,
  buildTaskActionChips,
  mergeActionChips,
  type ActionChip,
} from "./formatters/outbound-formatter";
import { getFinanceSummary } from "./finance-repository";
import type { HotCacheRedisClient, HotJarvisTurnContext } from "./hot-cache";
import {
  getHabitStreak,
  getTodayHabitsOverview,
  resolveDefinedHabitName,
} from "./habit-repository";
import {
  executeFuzzyCompleteTaskTool,
  executeFuzzyLogHabitTool,
  executeUpdateHabitDefinitionTool,
  executeUpdateLifeGoalTool,
  executeUpdateTaskTool,
  executeUpdateWorkspaceProjectTool,
  maybeDeduplicateCreateTask,
} from "./life-os/ops-patch-tools";
import {
  getJobFunnelMetrics,
  listJobApplications,
  logJobApplicationEntry,
} from "./job-repository";
import { executeLlmCompletion, executeLlmStream } from "./llm-router";
import { scrapeUrlViaFirecrawl, searchWebViaFirecrawl } from "./mcp/firecrawl";
import { formatINR } from "./money";
import {
  makeChangedWriteResult,
  makeNoopWriteResult,
  makeProposalWriteResult,
} from "./write-result";
import { getCachedMasterDossier } from "./rag/dossier-cache";
import {
  CANONICAL_GOAL_KINDS,
  findHabitDefinitionByName,
  findScheduleWindowByName,
  getLifeGoalByKind,
  getUserProfileSnapshot,
  listHabitDefinitions,
  upsertHabitDefinition,
  upsertLifeGoal,
  upsertScheduleWindow,
} from "./profile-repository";
import {
  approveProposal,
  createProposal,
  mapProposalToDomains,
  type JarvisProposalRecord,
  type MutatedDomain,
  type ProposalPrismaClient,
} from "./proposal-repository";
import {
  cancelOrCompleteReminder,
  createReminder,
  listReminders,
} from "./reminder-repository";
import { createTask, listTasks, parseTaskDueDate } from "./task-repository";
import {
  addHabitDefinitionArgsSchema,
  askUserArgsSchema,
  cancelReminderArgsSchema,
  completeTaskArgsSchema,
  createReminderArgsSchema,
  createTaskArgsSchema,
  executeProposalArgsSchema,
  getHabitStreakArgsSchema,
  getJarvisTools,
  listJobApplicationsArgsSchema,
  listRemindersArgsSchema,
  listTasksArgsSchema,
  logExpenseArgsSchema,
  logHabitArgsSchema,
  logJobApplicationArgsSchema,
  logLoanPaymentArgsSchema,
  proposeGoalUpdateArgsSchema,
  readSelfDossierArgsSchema,
  resetLoanPaymentsArgsSchema,
  saveLifeGoalArgsSchema,
  placesSearchArgsSchema,
  proposeBrowserApplicationArgsSchema,
  scrapeUrlArgsSchema,
  setScheduleWindowArgsSchema,
  voidFinanceEntryArgsSchema,
  webSearchArgsSchema,
} from "./tool-definitions";
import type { LlmMessage, LlmProviderName, LlmTier } from "./types";

export interface ExecutedToolRecord {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  latencyMs?: number;
}

/**
 * Clamps numeric pagination/day bounds before Zod schema validation so models
 * emitting e.g. `maxResults: 50` (when `toGroqSchema` relaxed JSON bounds) succeed seamlessly.
 */
function clampIntArgs(
  raw: Record<string, unknown>,
  bounds: Record<string, readonly [number, number]>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const val = next[key];
    if (val === undefined || val === null) continue;
    const numeric = typeof val === "number" ? val : Number(val);
    if (Number.isFinite(numeric)) {
      next[key] = Math.min(max, Math.max(min, Math.trunc(numeric)));
    }
  }
  return next;
}

export interface ToolLoopStreamHooks {
  onToken?: (delta: string) => void;
  onToolStart?: (toolName: string) => void;
  onToolDone?: (toolName: string, latencyMs: number, ok: boolean) => void;
}

export interface PendingQuestionPrompt {
  question: string;
  options: string[];
  topic?: string;
}

export interface ToolLoopResult {
  reply: string;
  executedTools: ExecutedToolRecord[];
  createdProposals: JarvisProposalRecord[];
  actionChips?: ActionChip[];
  pendingQuestion: PendingQuestionPrompt | null;
  mutatedDomains: MutatedDomain[];
  verifiedApprovalExecuted: boolean;
  provider: string;
  model: string;
  latencyMs: number;
}

export interface ToolExecutionContext {
  hasUserAnswer: boolean;
  channel?: "web" | "voice" | "telegram";
  prisma?: ProposalPrismaClient;
  hotContext?: HotJarvisTurnContext | null;
  pendingSlotRedis?: HotCacheRedisClient | null;
  firecrawlApiKey?: string | null;
  masterDossierOverride?: string | null;
  createdProposals: JarvisProposalRecord[];
  actionChips?: ActionChip[];
  pendingQuestion: PendingQuestionPrompt | null;
  mutatedDomains: Set<MutatedDomain>;
  verifiedApprovalExecuted: boolean;
}

/**
 * Safely appends deduplicated ActionChips onto a tool execution context.
 */
export function appendContextActionChips(
  ctx: ToolExecutionContext,
  chips: ReadonlyArray<ActionChip>,
): void {
  if (chips.length === 0) return;
  ctx.actionChips = mergeActionChips([ctx.actionChips ?? [], chips]);
}

/**
 * Dispatches an individual tool call. Money writes and updates to existing goals
 * are always routed into JarvisProposal instead of writing immediately.
 */
export async function dispatchTool(
  name: string,
  rawArgs: string,
  ctx: ToolExecutionContext,
): Promise<unknown> {
  let parsedJson: Record<string, unknown> = {};
  try {
    parsedJson = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    parsedJson = {};
  }

  switch (name) {
    case "askUser": {
      const args = askUserArgsSchema.parse(parsedJson);
      ctx.pendingQuestion = {
        question: args.question,
        options: args.options,
        topic: args.topic,
      };
      return {
        asked: true,
        question: args.question,
        options: args.options,
        topic: args.topic ?? null,
      };
    }

    case "getProfile": {
      return getUserProfileSnapshot(ctx.prisma);
    }

    case "saveLifeGoal": {
      if (!ctx.hasUserAnswer) {
        return {
          saved: false,
          error:
            "Cannot write a goal before the user answers an askUser question or states the value.",
        };
      }

      const args = saveLifeGoalArgsSchema.parse(parsedJson);
      const cleanKind = args.kind.toLowerCase();
      const isCanonical = (CANONICAL_GOAL_KINDS as readonly string[]).includes(
        cleanKind,
      );
      const usesLifeOsShape =
        !isCanonical ||
        args.horizon !== undefined ||
        args.goalType !== undefined ||
        args.areaSlug !== undefined ||
        args.parentGoalTitle !== undefined ||
        args.targetDate !== undefined;

      if (usesLifeOsShape) {
        const { listLifeAreas } = await import("./life-os/life-os-repository");
        const { createLifeOsGoal, listLifeOsGoals } =
          await import("./life-os/life-os-service");
        const { resolveUniqueSlugMatch, resolveUniqueTitleMatch } =
          await import("./life-os/title-resolver");

        let areaId: string | null = null;
        if (args.areaSlug) {
          const areas = await listLifeAreas({}, ctx.prisma as never);
          const areaMatch = resolveUniqueSlugMatch(args.areaSlug, areas);
          if (areaMatch.match) {
            areaId = areaMatch.match.id;
          } else if (areaMatch.ambiguous) {
            return {
              saved: false,
              error: `Multiple life areas match slug "${args.areaSlug}".`,
            };
          }
        }

        let parentGoalId: string | null = null;
        if (args.parentGoalTitle) {
          const goals = await listLifeOsGoals(undefined, ctx.prisma as never);
          const parentMatch = resolveUniqueTitleMatch(
            args.parentGoalTitle,
            goals,
          );
          if (parentMatch.match) {
            parentGoalId = parentMatch.match.id;
          } else if (parentMatch.ambiguous) {
            return {
              saved: false,
              error: `Multiple goals match "${args.parentGoalTitle}".`,
            };
          }
        }

        const existingGoals = await listLifeOsGoals(
          undefined,
          ctx.prisma as never,
        );
        const { findNearDuplicateEntity } = await import("./content-integrity");
        const dupGoal = findNearDuplicateEntity(args.title, existingGoals);
        if (
          dupGoal &&
          !(parsedJson as { confirmDuplicate?: boolean }).confirmDuplicate
        ) {
          ctx.pendingQuestion = {
            question: `You already have a goal titled "${dupGoal.match.title}". Update that goal instead of creating a duplicate?`,
            options: [
              `Update "${dupGoal.match.title}"`,
              "Create new goal anyway",
            ],
            topic: "goal_duplicate",
          };
          return {
            needsConfirmation: true,
            duplicateOf: dupGoal.match.title,
            error: `Near-duplicate goal "${dupGoal.match.title}" already exists. Ask the user before creating a duplicate.`,
          };
        }

        const goal = await createLifeOsGoal(
          {
            title: args.title,
            horizon: args.horizon ?? "short",
            goalType: args.goalType ?? "numeric",
            target: args.target ?? null,
            current: args.current ?? null,
            unit: args.unit ?? null,
            note: args.note ?? null,
            targetDate: args.targetDate ?? null,
            areaId,
            parentGoalId,
          },
          ctx.prisma as never,
        );
        ctx.mutatedDomains.add("goals");
        return {
          success: true,
          goal: { title: goal.title, horizon: goal.horizon },
        };
      }

      const existing = isCanonical
        ? await getLifeGoalByKind(cleanKind, ctx.prisma)
        : null;

      if (existing) {
        const targetMatches =
          args.target === undefined || existing.target === args.target;
        const unitMatches =
          args.unit === undefined ||
          (existing.unit ?? "").toLowerCase() === args.unit.toLowerCase();
        const titleMatches =
          !args.title ||
          existing.title.trim().toLowerCase() ===
            args.title.trim().toLowerCase();
        const currentMatches =
          args.current === undefined || existing.current === args.current;
        const noteMatches =
          args.note === undefined || existing.note === args.note;

        if (
          targetMatches &&
          unitMatches &&
          titleMatches &&
          currentMatches &&
          noteMatches
        ) {
          return {
            success: true,
            unchanged: true,
            status: "noop",
            reason: "already_matches",
            goal: {
              id: existing.id,
              kind: existing.kind,
              title: existing.title,
              target: existing.target,
              unit: existing.unit,
            },
            writeResult: makeNoopWriteResult({
              entity: "life_goal",
              id: existing.id,
              data: {
                kind: existing.kind,
                title: existing.title,
                target: existing.target,
                unit: existing.unit,
              },
              message: `${existing.title} already matches (${existing.target ?? "unset"}${existing.unit ? ` ${existing.unit}` : ""}). No duplicate proposal created.`,
            }),
          };
        }

        const summaryParts: string[] = [`Update ${args.title}`];
        if (args.target !== undefined) {
          summaryParts.push(
            args.unit?.toUpperCase().includes("INR")
              ? `to ${formatINR(args.target)}`
              : `to ${args.target}${args.unit ? ` ${args.unit}` : ""}`,
          );
        }
        const summary = summaryParts.join(" ");
        const { proposal } = await createProposal(
          {
            source: "chat",
            kind: "update_goal",
            summary,
            payload: {
              targetType: "goal",
              id: existing.id,
              kind: cleanKind,
              title: args.title,
              target: args.target,
              current: args.current,
              unit: args.unit,
              note: args.note,
            },
          },
          ctx.prisma,
        );
        ctx.createdProposals.push(proposal);
        return {
          proposed: true,
          status: "proposal",
          proposalId: proposal.id,
          summary: proposal.summary,
          message:
            "Goal already exists; created an approval proposal instead of overwriting.",
          writeResult: makeProposalWriteResult({
            entity: "life_goal",
            proposalId: proposal.id,
            summary: proposal.summary,
            message:
              "Goal already exists; created an approval proposal instead of overwriting.",
          }),
        };
      }

      const goal = await upsertLifeGoal(
        {
          kind: cleanKind,
          title: args.title,
          target: args.target,
          current: args.current,
          unit: args.unit,
          note: args.note,
        },
        ctx.prisma,
      );
      ctx.mutatedDomains.add("goals");
      ctx.mutatedDomains.add("finance");
      return {
        success: true,
        status: "changed",
        goal,
        writeResult: makeChangedWriteResult({
          entity: "life_goal",
          id: goal.id,
          data: {
            kind: goal.kind,
            title: goal.title,
            target: goal.target,
            unit: goal.unit,
          },
          message: `Saved ${goal.title}.`,
        }),
      };
    }

    case "addHabitDefinition": {
      if (!ctx.hasUserAnswer) {
        return {
          saved: false,
          error: "Ask the user to name or confirm habits before adding them.",
        };
      }
      const args = addHabitDefinitionArgsSchema.parse(parsedJson);
      const existing = await findHabitDefinitionByName(args.name, ctx.prisma);
      if (existing) {
        return {
          success: true,
          alreadyExists: true,
          habit: existing,
        };
      }
      const habit = await upsertHabitDefinition(args, ctx.prisma);
      ctx.mutatedDomains.add("goals");
      ctx.mutatedDomains.add("habits");
      return { success: true, habit };
    }

    case "setScheduleWindow": {
      if (!ctx.hasUserAnswer) {
        return {
          saved: false,
          error:
            "Ask the user for days and times via askUser before saving a schedule.",
        };
      }
      const args = setScheduleWindowArgsSchema.parse(parsedJson);
      const cleanKind = args.kind.toLowerCase();
      const existing = await findScheduleWindowByName(
        args.name,
        true,
        ctx.prisma,
      );

      if (existing) {
        const summary = `Update ${args.name} schedule (${args.weekdays.join(", ")} at ${args.startTime}${args.endTime ? `–${args.endTime}` : ""})`;
        const { proposal } = await createProposal(
          {
            source: "chat",
            kind: "update_goal",
            summary,
            payload: {
              targetType: "schedule",
              name: args.name,
              kind: cleanKind,
              weekdays: args.weekdays,
              startTime: args.startTime,
              endTime: args.endTime,
            },
          },
          ctx.prisma,
        );
        ctx.createdProposals.push(proposal);
        return {
          proposed: true,
          proposalId: proposal.id,
          summary: proposal.summary,
          message:
            "Schedule window already exists; created an approval proposal instead of overwriting.",
        };
      }

      const scheduleWindow = await upsertScheduleWindow(
        {
          ...args,
          rationale:
            args.rationale?.trim() ||
            `Scheduled ${args.name} on ${args.weekdays.join(", ")} at ${args.startTime} IST`,
        },
        ctx.prisma,
      );
      ctx.mutatedDomains.add("goals");
      return { success: true, scheduleWindow };
    }

    case "proposeGoalUpdate": {
      const args = proposeGoalUpdateArgsSchema.parse(parsedJson);
      const payload: Record<string, unknown> = {
        targetType: args.targetType,
        kind: args.kind,
        title: args.title,
        target: args.target,
        current: args.current,
        unit: args.unit,
        note: args.note,
        name: args.name,
        description: args.description,
        targetDays: args.targetDays,
        weekdays: args.weekdays,
        startTime: args.startTime,
        endTime: args.endTime,
      };
      const { proposal } = await createProposal(
        {
          source: "chat",
          kind: "update_goal",
          summary: args.summary,
          payload,
        },
        ctx.prisma,
      );
      ctx.createdProposals.push(proposal);
      return {
        proposed: true,
        proposalId: proposal.id,
        summary: proposal.summary,
        message: "Queued goal update proposal awaiting user approval.",
      };
    }

    case "createTask": {
      const args = createTaskArgsSchema.parse(parsedJson);
      const { resolveUniqueTitleMatch } =
        await import("./life-os/title-resolver");
      let workspaceProjectId: string | null = null;
      let matchedProjectTitle: string | null = null;
      let goalId: string | null = null;
      let matchedGoalTitle: string | null = null;

      if (args.workspaceProjectTitle) {
        const { listWorkspaceProjects } =
          await import("./life-os/life-os-repository");
        const projects = await listWorkspaceProjects(
          { status: "active" },
          ctx.prisma as never,
        );
        const activeProjects = projects.filter(
          (p) => !p.status || p.status === "active",
        );
        const projectMatch = resolveUniqueTitleMatch(
          args.workspaceProjectTitle,
          activeProjects,
        );
        if (projectMatch.match) {
          workspaceProjectId = projectMatch.match.id;
          matchedProjectTitle = projectMatch.match.title;
        } else {
          const activeTitles = activeProjects
            .map((p) => p.title.trim())
            .filter(Boolean);
          const availableText =
            activeTitles.length > 0
              ? `Active workspace projects: ${activeTitles.join(", ")}.`
              : "There are currently no active workspace projects.";
          return {
            error: projectMatch.ambiguous
              ? `Multiple active workspace projects match "${args.workspaceProjectTitle}". ${availableText} Task was not created.`
              : `No active workspace project matches "${args.workspaceProjectTitle}". ${availableText} Task was not created.`,
          };
        }
      }

      if (args.goalTitle) {
        const { listLifeOsGoals } = await import("./life-os/life-os-service");
        const goals = await listLifeOsGoals(undefined, ctx.prisma as never);
        const activeGoals = goals.filter(
          (g) =>
            !g.status ||
            g.status === "active" ||
            g.status === "on_track" ||
            g.status === "at_risk",
        );
        const goalMatch = resolveUniqueTitleMatch(args.goalTitle, activeGoals);
        if (goalMatch.match) {
          goalId = goalMatch.match.id;
          matchedGoalTitle = goalMatch.match.title;
        } else {
          const activeGoalTitles = activeGoals
            .map((g) => g.title.trim())
            .filter(Boolean);
          const availableText =
            activeGoalTitles.length > 0
              ? `Active goals: ${activeGoalTitles.join(", ")}.`
              : "There are currently no active goals.";
          return {
            error: goalMatch.ambiguous
              ? `Multiple active goals match "${args.goalTitle}". ${availableText} Task was not created.`
              : `No active goal matches "${args.goalTitle}". ${availableText} Task was not created.`,
          };
        }
      }

      const parsedDueDate = parseTaskDueDate(args.dueDate);
      const deduped = await maybeDeduplicateCreateTask(
        {
          title: args.title,
          description: args.description,
          priority: args.priority,
          projectTag: args.projectTag,
          dueDate: parsedDueDate,
          workspaceProjectId,
          goalId,
          matchedProjectTitle,
          matchedGoalTitle,
          subtasks: args.subtasks,
        },
        ctx,
      );
      if (deduped !== null) {
        return deduped;
      }

      const lifeOsClient = ctx.prisma as { jarvisTask?: unknown } | undefined;
      if (lifeOsClient?.jarvisTask) {
        try {
          const { createWorkspaceTask, LifeOsError } =
            await import("./life-os/life-os-service");
          try {
            const task = await createWorkspaceTask(
              {
                title: args.title,
                description: args.description ?? null,
                priority: args.priority ?? "medium",
                projectTag: args.projectTag ?? "personal",
                dueDate: parsedDueDate ?? null,
                workspaceProjectId,
                goalId,
                subtasks: args.subtasks?.map((s) => ({
                  title: s.title,
                  isCompleted: false,
                })),
              },
              ctx.prisma as never,
            );
            ctx.mutatedDomains.add("tasks");
            if (task.id) {
              appendContextActionChips(
                ctx,
                buildTaskActionChips(
                  { id: task.id, title: task.title },
                  "pair",
                ),
              );
            }
            return {
              success: true,
              task: {
                title: task.title,
                priority: task.priority,
                projectTag: task.projectTag,
                dueDate: task.dueDate,
                ...(matchedProjectTitle
                  ? { workspaceProjectTitle: matchedProjectTitle }
                  : {}),
                ...(matchedGoalTitle ? { goalTitle: matchedGoalTitle } : {}),
              },
            };
          } catch (err) {
            if (err instanceof LifeOsError) {
              throw err;
            }
            // fall through to legacy task writer for partial test mocks
          }
        } catch (err) {
          if (err instanceof Error && err.name === "LifeOsError") {
            return { error: err.message };
          }
        }
      }

      const task = await createTask(
        {
          title: args.title,
          description: args.description,
          priority: args.priority,
          projectTag: args.projectTag,
          dueDate: parsedDueDate,
          ...(workspaceProjectId !== null ? { workspaceProjectId } : {}),
          ...(goalId !== null ? { goalId } : {}),
        },
        ctx.prisma,
      );
      ctx.mutatedDomains.add("tasks");
      if (task.id) {
        appendContextActionChips(
          ctx,
          buildTaskActionChips({ id: task.id, title: task.title }, "pair"),
        );
      }
      return {
        success: true,
        status: "changed",
        task: {
          ...task,
          ...(matchedProjectTitle
            ? { workspaceProjectTitle: matchedProjectTitle }
            : {}),
          ...(matchedGoalTitle ? { goalTitle: matchedGoalTitle } : {}),
        },
        writeResult: makeChangedWriteResult({
          entity: "task",
          id: task.id,
          data: {
            title: task.title,
            status: task.status,
            priority: task.priority,
          },
          message: `Created task "${task.title}".`,
        }),
      };
    }

    case "completeTask": {
      const args = completeTaskArgsSchema.parse(parsedJson);
      return executeFuzzyCompleteTaskTool(args, ctx);
    }

    case "listTasks": {
      const args = listTasksArgsSchema.parse(parsedJson);
      const tasks = await listTasks(args, ctx.prisma);
      appendContextActionChips(
        ctx,
        tasks.slice(0, 4).flatMap((t) => {
          const isDone = t.status === "done" || t.status === "completed";
          const mode = isDone
            ? "completed"
            : tasks.length === 1
              ? "pair"
              : "open";
          return buildTaskActionChips(
            { id: t.id, title: t.title, status: t.status },
            mode,
          );
        }),
      );
      return { success: true, count: tasks.length, tasks };
    }

    case "logHabit": {
      const args = logHabitArgsSchema.parse(parsedJson);
      return executeFuzzyLogHabitTool(args, ctx);
    }

    case "getHabitStreak": {
      const args = getHabitStreakArgsSchema.parse(parsedJson);
      const habitName = await resolveDefinedHabitName(
        args.habitName,
        ctx.prisma,
      );
      const streak = await getHabitStreak(habitName, ctx.prisma);
      appendContextActionChips(
        ctx,
        buildHabitActionChips({ name: habitName }, "pair"),
      );
      return { habitName, streak };
    }

    case "logExpense": {
      const args = logExpenseArgsSchema.parse(parsedJson);
      const summary = `Log ${formatINR(args.amountRupees)} expense: ${args.description.trim()} (${args.category.trim().toLowerCase()})`;
      const { proposal } = await createProposal(
        {
          source: "chat",
          kind: "log_expense",
          summary,
          payload: {
            amountRupees: args.amountRupees,
            category: args.category.trim().toLowerCase(),
            description: args.description.trim(),
          },
        },
        ctx.prisma,
      );
      ctx.createdProposals.push(proposal);
      return {
        proposed: true,
        proposalId: proposal.id,
        summary: proposal.summary,
        message:
          "Expense queued as a proposal awaiting approval. Nothing written to finance ledger yet.",
      };
    }

    case "logLoanPayment": {
      const args = logLoanPaymentArgsSchema.parse(parsedJson);
      const summary = `Log ${formatINR(args.amountRupees)} loan payment${args.notes ? ` (${args.notes.trim()})` : ""}`;
      const { proposal } = await createProposal(
        {
          source: "chat",
          kind: "log_loan_payment",
          summary,
          payload: {
            amountRupees: args.amountRupees,
            notes: args.notes?.trim() || undefined,
          },
        },
        ctx.prisma,
      );
      ctx.createdProposals.push(proposal);
      return {
        proposed: true,
        status: "proposal",
        proposalId: proposal.id,
        summary: proposal.summary,
        message:
          "Loan payment queued as a proposal awaiting approval. Nothing written to finance ledger yet.",
        writeResult: makeProposalWriteResult({
          entity: "loan_payment",
          proposalId: proposal.id,
          summary: proposal.summary,
          message:
            "Loan payment queued as a proposal awaiting approval. Nothing written to finance ledger yet.",
        }),
      };
    }

    case "getFinanceSummary": {
      const summary = await getFinanceSummary(ctx.prisma);
      return {
        loan: summary.loan,
        income: summary.income,
        family: summary.family,
        relocation: summary.relocation,
        monthly: summary.monthly,
        recentEntries: summary.recentEntries.slice(0, 10),
      };
    }

    case "voidFinanceEntry": {
      const args = voidFinanceEntryArgsSchema.parse(parsedJson);
      const summary = `Void finance entry ${args.entryId}: ${args.reason}`;
      const { proposal } = await createProposal(
        {
          source: "chat",
          kind: "void_finance_entry",
          summary,
          payload: {
            entryId: args.entryId,
            reason: args.reason,
          },
        },
        ctx.prisma,
      );
      ctx.createdProposals.push(proposal);
      return {
        proposed: true,
        proposalId: proposal.id,
        summary: proposal.summary,
        message:
          "Finance entry void queued as a proposal awaiting approval. Nothing voided yet.",
      };
    }

    case "resetLoanPayments": {
      const args = resetLoanPaymentsArgsSchema.parse(parsedJson);
      const summary = `Reset all recorded loan payments: ${args.reason}`;
      const { proposal } = await createProposal(
        {
          source: "chat",
          kind: "reset_loan_payments",
          summary,
          payload: {
            reason: args.reason,
          },
        },
        ctx.prisma,
      );
      ctx.createdProposals.push(proposal);
      return {
        proposed: true,
        proposalId: proposal.id,
        summary: proposal.summary,
        message:
          "Loan payment reset queued as a proposal awaiting approval. Nothing reset yet.",
      };
    }

    case "executeProposal": {
      const args = executeProposalArgsSchema.parse(parsedJson);
      const resolution = await approveProposal(args.proposalId, {
        prisma: ctx.prisma,
      });
      if (resolution.ok && resolution.proposal) {
        ctx.verifiedApprovalExecuted = true;
        const domains = mapProposalToDomains(
          resolution.proposal.kind,
          (resolution.proposal.payload ?? null) as Record<
            string,
            unknown
          > | null,
        );
        for (const domain of domains) {
          ctx.mutatedDomains.add(domain);
        }
      }
      return {
        ok: resolution.ok,
        status: resolution.status,
        proposalId: args.proposalId,
        summary: resolution.proposal?.summary ?? null,
        message: resolution.message,
        updatedTotals: resolution.updatedTotals ?? null,
      };
    }

    case "logJobApplication": {
      const args = logJobApplicationArgsSchema.parse(parsedJson);
      const app = await logJobApplicationEntry(args);
      const funnel = await getJobFunnelMetrics();
      return {
        success: true,
        jobApplication: app,
        funnelTotal: funnel.metrics.total,
      };
    }

    case "listJobApplications": {
      const args = listJobApplicationsArgsSchema.parse(parsedJson);
      const apps = await listJobApplications(args);
      return { success: true, count: apps.length, applications: apps };
    }

    case "createReminder": {
      const args = createReminderArgsSchema.parse(parsedJson);
      const source =
        ctx.channel === "voice"
          ? "voice"
          : ctx.channel === "telegram"
            ? "telegram"
            : "ai";
      const reminder = await createReminder(
        {
          ...args,
          source,
          rationale:
            args.rationale?.trim() ||
            `Created via ${source} reminder: ${args.message.trim().slice(0, 120)}`,
        },
        ctx.prisma,
      );
      ctx.mutatedDomains.add("reminders");
      return {
        success: true,
        reminder: {
          id: reminder.id,
          message: reminder.message || reminder.title,
          dueAt: reminder.dueAt.toISOString(),
          recurrence: reminder.recurrence,
          source: reminder.source ?? source,
          category: reminder.category ?? args.category ?? "general",
        },
      };
    }

    case "listReminders": {
      const args = listRemindersArgsSchema.parse(parsedJson);
      const reminders = await listReminders(
        args.status ?? "pending",
        ctx.prisma,
      );
      return {
        success: true,
        count: reminders.length,
        reminders: reminders.map((r) => ({
          id: r.id,
          message: r.message || r.title,
          dueAt: r.dueAt.toISOString(),
          recurrence: r.recurrence,
          isCompleted: r.isCompleted,
          source: r.source ?? "ai",
          category: r.category ?? "general",
        })),
      };
    }

    case "cancelReminder": {
      const args = cancelReminderArgsSchema.parse(parsedJson);
      const target = args.reminderId || args.query;
      if (!target) {
        return {
          success: false,
          error: "Either reminderId or query must be provided.",
        };
      }
      const res = await cancelOrCompleteReminder(target, ctx.prisma);
      if (res.cancelled) {
        ctx.mutatedDomains.add("reminders");
      }
      return {
        success: res.cancelled,
        ...res,
      };
    }

    case "placesSearch": {
      const args = placesSearchArgsSchema.parse(
        clampIntArgs(parsedJson, { pageSize: [1, 20], maxPages: [1, 3] }),
      );
      const { searchPlaces } = await import("./places/places-service");
      return searchPlaces(args);
    }

    case "proposeBrowserApplication": {
      const args = proposeBrowserApplicationArgsSchema.parse(parsedJson);
      const { proposeBrowserApplication } =
        await import("./browser/apply-proposal");
      const result = await proposeBrowserApplication(args, {
        prisma: ctx.prisma as never,
      });
      if (result.proposed) ctx.createdProposals.push(result.proposal);
      return result.proposed
        ? {
            proposed: true,
            proposalId: result.proposalId,
            summary: result.summary,
          }
        : result;
    }

    case "webSearch": {
      const args = webSearchArgsSchema.parse(
        clampIntArgs(parsedJson, { limit: [1, 10] }),
      );
      return searchWebViaFirecrawl(
        args.query,
        args.limit ?? 5,
        ctx.firecrawlApiKey !== undefined
          ? { apiKeyOverride: ctx.firecrawlApiKey }
          : undefined,
      );
    }

    case "scrapeUrl": {
      const args = scrapeUrlArgsSchema.parse(parsedJson);
      return scrapeUrlViaFirecrawl(
        args.url,
        ctx.firecrawlApiKey !== undefined
          ? { apiKeyOverride: ctx.firecrawlApiKey }
          : undefined,
      );
    }

    case "readSelfDossier": {
      const args = readSelfDossierArgsSchema.parse(parsedJson);
      const dossier =
        ctx.masterDossierOverride !== undefined
          ? ctx.masterDossierOverride
          : await getCachedMasterDossier().catch(() => null);
      if (!dossier) {
        return {
          found: false,
          dossier: null,
          note: "Compiled Master Dossier is not available yet. Run Self-Training Compiler on /admin/brain.",
        };
      }
      if (args.section) {
        const needle = args.section.toLowerCase();
        const sections = dossier.split(/\n(?=# )/);
        const matched = sections.filter((s) =>
          (s.split("\n")[0] ?? "").toLowerCase().includes(needle),
        );
        if (matched.length > 0) {
          return {
            found: true,
            section: args.section,
            dossier: matched.join("\n\n").slice(0, 12_000),
          };
        }
      }
      return {
        found: true,
        section: "full",
        dossier: dossier.slice(0, 12_000),
      };
    }

    case "manageLifeArea": {
      const { manageLifeAreaArgsSchema } = await import("./tool-definitions");
      const args = manageLifeAreaArgsSchema.parse(parsedJson);
      const { listLifeAreas, createLifeArea } =
        await import("./life-os/life-os-repository");
      if (args.action === "list") {
        const areas = await listLifeAreas({}, ctx.prisma as never);
        return {
          areas: areas.map((a) => ({
            slug: a.slug,
            name: a.name,
            icon: a.icon,
          })),
        };
      }
      if (!args.name) {
        return { error: "name is required to create a Life Area." };
      }
      const area = await createLifeArea(
        {
          name: args.name,
          icon: args.icon ?? "🗂️",
          description: args.description,
        },
        ctx.prisma as never,
      );
      ctx.mutatedDomains.add("goals");
      return { success: true, area: { slug: area.slug, name: area.name } };
    }

    case "manageWorkspaceProject": {
      const { manageWorkspaceProjectArgsSchema } =
        await import("./tool-definitions");
      const args = manageWorkspaceProjectArgsSchema.parse(parsedJson);
      const {
        listWorkspaceProjects,
        createWorkspaceProject,
        updateWorkspaceProject,
      } = await import("./life-os/life-os-repository");
      const { listLifeOsGoals } = await import("./life-os/life-os-service");

      if (args.action === "list") {
        const projects = await listWorkspaceProjects({}, ctx.prisma as never);
        return {
          projects: projects.map((p) => ({
            title: p.title,
            status: p.status,
            priority: p.priority,
          })),
        };
      }
      if (!args.title) {
        return { error: "title is required for create/update." };
      }
      // Resolve goalId by title
      let goalId: string | undefined;
      if (args.goalTitle) {
        const goals = await listLifeOsGoals(undefined, ctx.prisma as never);
        const matches = goals.filter(
          (g) => g.title.toLowerCase() === args.goalTitle!.toLowerCase(),
        );
        if (matches.length === 1) {
          goalId = matches[0]!.id;
        } else if (matches.length > 1) {
          return {
            error: `Multiple goals match "${args.goalTitle}". Specify a unique title.`,
          };
        }
      }
      // Resolve areaId by slug
      let areaId: string | undefined;
      if (args.areaSlug) {
        const { listLifeAreas } = await import("./life-os/life-os-repository");
        const areas = await listLifeAreas({}, ctx.prisma as never);
        const area = areas.find((a) => a.slug === args.areaSlug);
        if (area) areaId = area.id;
      }

      if (args.action === "create") {
        const existingProjects = await listWorkspaceProjects(
          {},
          ctx.prisma as never,
        );
        const { findNearDuplicateEntity } = await import("./content-integrity");
        const dupProj = findNearDuplicateEntity(args.title, existingProjects);
        if (
          dupProj &&
          !(parsedJson as { confirmDuplicate?: boolean }).confirmDuplicate
        ) {
          ctx.pendingQuestion = {
            question: `A project titled "${dupProj.match.title}" already exists. Update it instead of creating a duplicate?`,
            options: [
              `Update "${dupProj.match.title}"`,
              "Create new project anyway",
            ],
            topic: "project_duplicate",
          };
          return {
            needsConfirmation: true,
            duplicateOf: dupProj.match.title,
            error: `Near-duplicate project "${dupProj.match.title}" already exists. Ask the user before creating a duplicate.`,
          };
        }

        const project = await createWorkspaceProject(
          {
            title: args.title,
            summary: args.summary,
            status: (args.status as "active") ?? "active",
            priority: (args.priority as "medium") ?? "medium",
            goalId,
            areaId,
          },
          ctx.prisma as never,
        );
        ctx.mutatedDomains.add("goals");
        return { success: true, project: { title: project.title } };
      }
      // update: find by title
      const all = await listWorkspaceProjects({}, ctx.prisma as never);
      const existing = all.find(
        (p) => p.title.toLowerCase() === args.title!.toLowerCase(),
      );
      if (!existing) {
        return { error: `No project found with title "${args.title}".` };
      }
      await updateWorkspaceProject(
        existing.id,
        {
          summary: args.summary,
          status: args.status as "active",
          priority: args.priority as "medium",
          goalId,
          areaId,
        },
        ctx.prisma as never,
      );
      ctx.mutatedDomains.add("goals");
      return { success: true, updated: args.title };
    }

    case "getLifeOsSnapshot": {
      const { getLifeOsSnapshot, formatLifeOsSnapshotText } =
        await import("./life-os/life-os-snapshot");
      const [snapshot, openTasks, todayHabits] = await Promise.all([
        getLifeOsSnapshot(ctx.prisma as never),
        listTasks({ status: "pending" }, ctx.prisma).catch(() => []),
        getTodayHabitsOverview(ctx.prisma).catch(() => []),
      ]);
      appendContextActionChips(ctx, [
        ...openTasks
          .slice(0, 3)
          .flatMap((t) =>
            buildTaskActionChips(
              { id: t.id, title: t.title, status: t.status },
              "open",
            ),
          ),
        ...todayHabits
          .filter((h) => !h.completedToday)
          .slice(0, 3)
          .flatMap((h) => buildHabitActionChips({ name: h.name }, "open")),
      ]);
      return {
        ...snapshot,
        text: formatLifeOsSnapshotText(snapshot),
      };
    }

    case "decomposeGoal": {
      const { decomposeGoalArgsSchema } = await import("./tool-definitions");
      const args = decomposeGoalArgsSchema.parse(parsedJson);
      const { listLifeOsGoals } = await import("./life-os/life-os-service");
      const goals = await listLifeOsGoals(undefined, ctx.prisma as never);
      const matches = goals.filter(
        (g) => g.title.toLowerCase() === args.goalTitle.toLowerCase(),
      );
      if (matches.length === 0) {
        return { error: `No goal found with title "${args.goalTitle}".` };
      }
      const goal = matches[0]!;
      const { decomposeGoal } = await import("./life-os/goal-architect");
      const result = await decomposeGoal(
        {
          id: goal.id,
          title: goal.title,
          note: goal.note ?? null,
          horizon: goal.horizon,
          goalType: goal.goalType,
          areaId: goal.areaId ?? null,
        },
        { prisma: ctx.prisma },
      );
      if (result.ok && result.proposal) {
        ctx.createdProposals.push(result.proposal);
      }
      return result;
    }

    case "updateTask": {
      return executeUpdateTaskTool(parsedJson, ctx);
    }

    case "updateWorkspaceProject": {
      return executeUpdateWorkspaceProjectTool(parsedJson, ctx);
    }

    case "updateLifeGoal": {
      return executeUpdateLifeGoalTool(parsedJson, ctx);
    }

    case "updateHabitDefinition": {
      return executeUpdateHabitDefinitionTool(parsedJson, ctx);
    }

    case "listCalendarEvents": {
      const { listCalendarEventsArgsSchema } =
        await import("./tool-definitions");
      const args = listCalendarEventsArgsSchema.parse(
        clampIntArgs(parsedJson, { daysAhead: [1, 60], maxResults: [1, 30] }),
      );
      try {
        const { listCalendarEvents } =
          await import("./google/calendar-service");
        const events = await listCalendarEvents(args, {
          prisma: ctx.prisma as never,
        });
        return {
          success: true,
          count: events.length,
          events: events.map((e) => ({
            summary: e.summary,
            startIst: e.startIst,
            endIst: e.endIst,
            ...(e.location ? { location: e.location } : {}),
          })),
        };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed loading calendar events.",
        };
      }
    }

    case "createCalendarEvent": {
      const { createCalendarEventArgsSchema } =
        await import("./tool-definitions");
      const args = createCalendarEventArgsSchema.parse(parsedJson);
      try {
        const { createCalendarEvent } =
          await import("./google/calendar-service");
        const created = await createCalendarEvent(args, {
          prisma: ctx.prisma as never,
        });
        ctx.mutatedDomains.add("reminders");
        return {
          ok: true,
          success: true,
          event: {
            summary: created.event.summary,
            startIst: created.event.startIst,
            endIst: created.event.endIst,
            ...(created.event.location
              ? { location: created.event.location }
              : {}),
          },
        };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed creating calendar event.",
        };
      }
    }

    case "updateCalendarEvent": {
      const { updateCalendarEventArgsSchema } =
        await import("./tool-definitions");
      const args = updateCalendarEventArgsSchema.parse(parsedJson);
      try {
        const { updateCalendarEvent } =
          await import("./google/calendar-service");
        const updated = await updateCalendarEvent(args, {
          prisma: ctx.prisma as never,
        });
        if (!updated.ok) return { error: updated.error };
        ctx.mutatedDomains.add("reminders");
        return {
          ok: true,
          success: true,
          event: {
            summary: updated.event.summary,
            startIst: updated.event.startIst,
            endIst: updated.event.endIst,
          },
        };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed updating calendar event.",
        };
      }
    }

    case "proposeDeleteCalendarEvent": {
      const { proposeDeleteCalendarEventArgsSchema } =
        await import("./tool-definitions");
      const args = proposeDeleteCalendarEventArgsSchema.parse(parsedJson);
      try {
        const { proposeDeleteCalendarEvent } =
          await import("./google/calendar-service");
        const res = await proposeDeleteCalendarEvent(args, {
          prisma: ctx.prisma as never,
        });
        if (!res.proposed) return { error: res.error };
        ctx.createdProposals.push(res.proposal);
        return {
          proposed: true,
          proposalId: res.proposal.id,
          summary: res.proposal.summary,
          message:
            "Queued calendar event deletion proposal awaiting user approval. Nothing deleted yet.",
        };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed queueing calendar event deletion.",
        };
      }
    }

    case "syncScheduleWindowsToGoogleCalendar": {
      try {
        const { syncScheduleWindowsToGoogleCalendar } =
          await import("./google/calendar-service");
        const syncRes = await syncScheduleWindowsToGoogleCalendar({
          prisma: ctx.prisma as never,
        });
        ctx.mutatedDomains.add("reminders");
        return {
          ok: true,
          success: true,
          syncedCount: syncRes.syncedCount,
          createdCount: syncRes.createdCount,
          updatedCount: syncRes.updatedCount,
        };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed syncing ScheduleWindows to Google Calendar.",
        };
      }
    }

    case "searchEmails": {
      const { searchEmailsArgsSchema } = await import("./tool-definitions");
      const args = searchEmailsArgsSchema.parse(
        clampIntArgs(parsedJson, { maxResults: [1, 8] }),
      );
      try {
        const { searchEmails } = await import("./google/gmail-service");
        const emails = await searchEmails(args, {
          prisma: ctx.prisma as never,
        });
        return {
          success: true,
          count: emails.length,
          emails: emails.map((e) => ({
            handle: e.handle,
            from: e.from,
            subject: e.subject,
            dateLabel: e.dateLabel,
            snippet: e.snippet,
            isUnread: e.isUnread,
          })),
        };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : "Gmail search failed.",
        };
      }
    }

    case "readEmailThread": {
      const { readEmailThreadArgsSchema } = await import("./tool-definitions");
      const args = readEmailThreadArgsSchema.parse(parsedJson);
      try {
        const { readEmailThread } = await import("./google/gmail-service");
        const thread = await readEmailThread(args, {
          prisma: ctx.prisma as never,
        });
        if (!thread) {
          return {
            error: `No email thread found matching "${args.threadIdOrQuery}".`,
          };
        }
        return {
          success: true,
          subject: thread.subject,
          participants: thread.participants,
          messageCount: thread.messageCount,
          body: thread.body,
          truncated: thread.truncated,
        };
      } catch (err) {
        return {
          error:
            err instanceof Error ? err.message : "Failed reading email thread.",
        };
      }
    }

    case "createGmailDraft": {
      const { createGmailDraftArgsSchema } = await import("./tool-definitions");
      const args = createGmailDraftArgsSchema.parse(parsedJson);
      try {
        const { createGmailDraft } = await import("./google/gmail-service");
        const receipt = await createGmailDraft(args, {
          prisma: ctx.prisma as never,
        });
        appendContextActionChips(ctx, [receipt.actionChip]);
        return {
          ok: true,
          success: true,
          to: receipt.to,
          subject: receipt.subject,
          draftUrl: receipt.draftUrl,
          message:
            "Saved Gmail draft only (not sent). Use the Open Gmail Draft chip to review and send.",
        };
      } catch (err) {
        return {
          error:
            err instanceof Error ? err.message : "Failed creating Gmail draft.",
        };
      }
    }

    case "extractEmailActionItems": {
      const { extractEmailActionItemsArgsSchema } =
        await import("./tool-definitions");
      const args = extractEmailActionItemsArgsSchema.parse(
        clampIntArgs(parsedJson, { maxResults: [1, 8] }),
      );
      try {
        const { extractEmailActionItems } =
          await import("./google/gmail-service");
        const items = await extractEmailActionItems(args, {
          prisma: ctx.prisma as never,
        });
        return { success: true, count: items.length, actionItems: items };
      } catch (err) {
        return {
          error:
            err instanceof Error
              ? err.message
              : "Failed extracting email action items.",
        };
      }
    }

    default:
      return { error: `Unrecognized tool function: "${name}".` };
  }
}

/**
 * Runs a bounded multi-turn tool calling loop up to 4 hops.
 */
export async function executeToolLoop(
  messages: LlmMessage[],
  options?: {
    tier?: LlmTier;
    channel?: "web" | "voice" | "telegram";
    resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
    firecrawlApiKey?: string | null;
    signal?: AbortSignal;
    hasUserAnswer?: boolean;
    prisma?: ProposalPrismaClient;
    completionFn?: typeof executeLlmCompletion;
    streamCompletionFn?: typeof executeLlmStream;
    streamHooks?: ToolLoopStreamHooks;
    definedHabitNames?: string[];
  },
): Promise<ToolLoopResult> {
  const completionFn = options?.completionFn ?? executeLlmCompletion;
  const useStreaming = Boolean(
    options?.streamHooks || options?.streamCompletionFn,
  );
  const streamCompletionFn = options?.streamCompletionFn ?? executeLlmStream;
  const tier = options?.tier ?? "reasoning";
  const currentMessages: LlmMessage[] = [...messages];
  const executedTools: ExecutedToolRecord[] = [];
  const ctx: ToolExecutionContext = {
    hasUserAnswer: options?.hasUserAnswer ?? true,
    channel: options?.channel,
    prisma: options?.prisma,
    firecrawlApiKey: options?.firecrawlApiKey,
    createdProposals: [],
    actionChips: [],
    pendingQuestion: null,
    mutatedDomains: new Set<MutatedDomain>(),
    verifiedApprovalExecuted: false,
  };

  let definedHabitNames = options?.definedHabitNames;
  if (!definedHabitNames) {
    try {
      const habits = await listHabitDefinitions(false, options?.prisma);
      definedHabitNames = habits.map((h) => h.name);
    } catch {
      definedHabitNames = [];
    }
  }

  const tools = getJarvisTools(definedHabitNames);

  const runHop = (hopMessages: LlmMessage[], toolChoice: "auto" | "none") => {
    const req = {
      tier,
      messages: hopMessages,
      tools: toolChoice === "auto" ? tools : undefined,
      toolChoice: toolChoice === "auto" ? ("auto" as const) : ("none" as const),
      temperature: 0.7,
      resolvedKeys: options?.resolvedKeys,
    };
    if (useStreaming) {
      return streamCompletionFn(req, {
        onToken: options?.streamHooks?.onToken,
        signal: options?.signal,
      });
    }
    return completionFn(req);
  };

  let hopCount = 0;
  let lastProvider = "unknown";
  let lastModel = "unknown";
  let totalLatencyMs = 0;

  while (hopCount < 4) {
    const completion = await runHop(currentMessages, "auto");

    lastProvider = completion.provider;
    lastModel = completion.model;
    totalLatencyMs += completion.latencyMs;

    if (!completion.toolCalls || completion.toolCalls.length === 0) {
      return {
        reply: completion.content,
        executedTools,
        createdProposals: ctx.createdProposals,
        actionChips: ctx.actionChips ?? [],
        pendingQuestion: ctx.pendingQuestion,
        mutatedDomains: Array.from(ctx.mutatedDomains),
        verifiedApprovalExecuted: ctx.verifiedApprovalExecuted,
        provider: lastProvider,
        model: lastModel,
        latencyMs: totalLatencyMs,
      };
    }

    currentMessages.push({
      role: "assistant",
      content: completion.content || null,
      tool_calls: completion.toolCalls,
    });

    for (const toolCall of completion.toolCalls) {
      let result: unknown;
      let parsedArgs: Record<string, unknown> = {};
      let toolOk = true;
      const toolStart = performance.now();

      options?.streamHooks?.onToolStart?.(toolCall.function.name);

      try {
        parsedArgs = toolCall.function.arguments
          ? JSON.parse(toolCall.function.arguments)
          : {};
        result = await dispatchTool(
          toolCall.function.name,
          toolCall.function.arguments,
          ctx,
        );
        if (
          result &&
          typeof result === "object" &&
          (("error" in result &&
            Boolean((result as { error?: unknown }).error)) ||
            ("ok" in result && (result as { ok?: boolean }).ok === false))
        ) {
          toolOk = false;
        }
      } catch (err) {
        toolOk = false;
        result = {
          error:
            err instanceof Error
              ? err.message
              : "Tool parameter validation failed.",
        };
      }

      const toolLatencyMs =
        result &&
        typeof result === "object" &&
        typeof (result as { latencyMs?: unknown }).latencyMs === "number"
          ? (result as { latencyMs: number }).latencyMs
          : Math.round(performance.now() - toolStart);

      options?.streamHooks?.onToolDone?.(
        toolCall.function.name,
        toolLatencyMs,
        toolOk,
      );

      executedTools.push({
        name: toolCall.function.name,
        args: parsedArgs,
        result,
        latencyMs: toolLatencyMs,
      });

      currentMessages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: JSON.stringify(result),
      });
    }

    // When JARVIS calls askUser, pause immediately and hand the question + buttons to the user.
    if (ctx.pendingQuestion) {
      const prose = completion.content?.trim() ?? "";
      const q = ctx.pendingQuestion.question;
      const reply = prose.includes(q) ? prose : prose ? `${prose}\n\n${q}` : q;

      return {
        reply,
        executedTools,
        createdProposals: ctx.createdProposals,
        actionChips: ctx.actionChips ?? [],
        pendingQuestion: ctx.pendingQuestion,
        mutatedDomains: Array.from(ctx.mutatedDomains),
        verifiedApprovalExecuted: ctx.verifiedApprovalExecuted,
        provider: lastProvider,
        model: lastModel,
        latencyMs: totalLatencyMs,
      };
    }

    hopCount++;
  }

  const finalCompletion = await runHop(currentMessages, "none");

  totalLatencyMs += finalCompletion.latencyMs;

  return {
    reply: finalCompletion.content,
    executedTools,
    createdProposals: ctx.createdProposals,
    actionChips: ctx.actionChips ?? [],
    pendingQuestion: ctx.pendingQuestion,
    mutatedDomains: Array.from(ctx.mutatedDomains),
    verifiedApprovalExecuted: ctx.verifiedApprovalExecuted,
    provider: finalCompletion.provider,
    model: finalCompletion.model,
    latencyMs: totalLatencyMs,
  };
}
