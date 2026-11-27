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

import { getFinanceSummary } from "./finance-repository";
import {
  getHabitStreak,
  logHabitEntry,
  resolveDefinedHabitName,
} from "./habit-repository";
import {
  getJobFunnelMetrics,
  listJobApplications,
  logJobApplicationEntry,
} from "./job-repository";
import { executeLlmCompletion, executeLlmStream } from "./llm-router";
import { scrapeUrlViaFirecrawl, searchWebViaFirecrawl } from "./mcp/firecrawl";
import { formatINR } from "./money";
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
import {
  completeTask,
  completeTaskByTitle,
  createTask,
  listTasks,
  parseTaskDueDate,
} from "./task-repository";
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
  firecrawlApiKey?: string | null;
  masterDossierOverride?: string | null;
  createdProposals: JarvisProposalRecord[];
  pendingQuestion: PendingQuestionPrompt | null;
  mutatedDomains: Set<MutatedDomain>;
  verifiedApprovalExecuted: boolean;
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
      const existing = isCanonical
        ? await getLifeGoalByKind(cleanKind, ctx.prisma)
        : null;

      if (existing) {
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
          proposalId: proposal.id,
          summary: proposal.summary,
          message:
            "Goal already exists; created an approval proposal instead of overwriting.",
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
      return { success: true, goal };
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
      const task = await createTask(
        {
          title: args.title,
          description: args.description,
          priority: args.priority,
          projectTag: args.projectTag,
          dueDate: parseTaskDueDate(args.dueDate),
        },
        ctx.prisma,
      );
      ctx.mutatedDomains.add("tasks");
      return { success: true, task };
    }

    case "completeTask": {
      const args = completeTaskArgsSchema.parse(parsedJson);
      if (args.taskId) {
        const task = await completeTask(args.taskId, ctx.prisma);
        ctx.mutatedDomains.add("tasks");
        return { success: true, task };
      }
      if (args.query) {
        const res = await completeTaskByTitle(args.query, ctx.prisma);
        if (res.completed) {
          ctx.mutatedDomains.add("tasks");
        }
        return res;
      }
      return {
        success: false,
        error: "Either taskId or query must be provided.",
      };
    }

    case "listTasks": {
      const args = listTasksArgsSchema.parse(parsedJson);
      const tasks = await listTasks(args, ctx.prisma);
      return { success: true, count: tasks.length, tasks };
    }

    case "logHabit": {
      const args = logHabitArgsSchema.parse(parsedJson);
      const habit = await logHabitEntry(args, ctx.prisma);
      const streak = await getHabitStreak(habit.habitName, ctx.prisma);
      ctx.mutatedDomains.add("habits");
      return {
        success: true,
        habitName: habit.habitName,
        completed: habit.completed,
        streak,
      };
    }

    case "getHabitStreak": {
      const args = getHabitStreakArgsSchema.parse(parsedJson);
      const habitName = await resolveDefinedHabitName(
        args.habitName,
        ctx.prisma,
      );
      const streak = await getHabitStreak(habitName, ctx.prisma);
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
        proposalId: proposal.id,
        summary: proposal.summary,
        message:
          "Loan payment queued as a proposal awaiting approval. Nothing written to finance ledger yet.",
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
            `Created via ${source} to remind Divyesh: ${args.message.trim().slice(0, 120)}`,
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

    case "webSearch": {
      const args = webSearchArgsSchema.parse(parsedJson);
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
    pendingQuestion: ctx.pendingQuestion,
    mutatedDomains: Array.from(ctx.mutatedDomains),
    verifiedApprovalExecuted: ctx.verifiedApprovalExecuted,
    provider: finalCompletion.provider,
    model: finalCompletion.model,
    latencyMs: totalLatencyMs,
  };
}
