/**
 * @file tool-orchestrator.ts
 * @description Autonomous tool calling loop for JARVIS co-pilot.
 *              Executes reasoning-tier completions, validates tool call arguments with Zod,
 *              dispatches to specialized repositories, and caps loop execution at 4 hops.
 *
 * @responsibilities
 * - Execute bounded multi-hop tool loop (max 4 iterations).
 * - Validate tool arguments for tasks, habits, finance entries, and job applications.
 * - Append tool execution messages with tool_call_id according to OpenAI protocol.
 * - Provide graceful fallback if hop limit is reached.
 *
 * @dependencies
 * - src/server/jarvis/llm-router.ts: LLM completion engine
 * - src/server/jarvis/tool-definitions.ts: Schemas and Zod parsers
 * - src/server/jarvis/task-repository.ts: Task mutations
 * - src/server/jarvis/habit-repository.ts: Habit logging & streaks
 * - src/server/jarvis/finance-repository.ts: Expenses & loan payments
 * - src/server/jarvis/job-repository.ts: Job application tracking
 * - src/server/jarvis/types.ts: Type contracts
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  getFinanceSummary,
  logExpenseEntry,
  logLoanPaymentEntry,
} from "./finance-repository";
import {
  getHabitStreak,
  logHabitEntry,
  normalizeHabitName,
} from "./habit-repository";
import {
  getJobFunnelMetrics,
  listJobApplications,
  logJobApplicationEntry,
} from "./job-repository";
import { executeLlmCompletion } from "./llm-router";
import {
  completeTask,
  completeTaskByTitle,
  createTask,
  listTasks,
} from "./task-repository";
import { createReminder } from "./reminder-repository";
import {
  completeTaskArgsSchema,
  createReminderArgsSchema,
  createTaskArgsSchema,
  getHabitStreakArgsSchema,
  JARVIS_TOOLS,
  listJobApplicationsArgsSchema,
  listTasksArgsSchema,
  logExpenseArgsSchema,
  logHabitArgsSchema,
  logJobApplicationArgsSchema,
  logLoanPaymentArgsSchema,
} from "./tool-definitions";
import type { LlmMessage } from "./types";

export interface ExecutedToolRecord {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

export interface ToolLoopResult {
  reply: string;
  executedTools: ExecutedToolRecord[];
  provider: string;
  model: string;
  latencyMs: number;
}

/**
 * Dispatches an individual tool call to the corresponding database repository.
 */
async function dispatchTool(name: string, rawArgs: string): Promise<unknown> {
  let parsedJson: Record<string, unknown> = {};
  try {
    parsedJson = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    parsedJson = {};
  }

  switch (name) {
    case "createTask": {
      const args = createTaskArgsSchema.parse(parsedJson);
      const task = await createTask(args);
      return { success: true, task };
    }

    case "completeTask": {
      const args = completeTaskArgsSchema.parse(parsedJson);
      if (args.taskId) {
        const task = await completeTask(args.taskId);
        return { success: true, task };
      }
      if (args.query) {
        return completeTaskByTitle(args.query);
      }
      return {
        success: false,
        error: "Either taskId or query must be provided.",
      };
    }

    case "listTasks": {
      const args = listTasksArgsSchema.parse(parsedJson);
      const tasks = await listTasks(args);
      return { success: true, count: tasks.length, tasks };
    }

    case "logHabit": {
      const args = logHabitArgsSchema.parse(parsedJson);
      const habit = await logHabitEntry(args);
      const streak = await getHabitStreak(habit.habitName);
      return {
        success: true,
        habitName: habit.habitName,
        completed: habit.completed,
        streak,
      };
    }

    case "getHabitStreak": {
      const args = getHabitStreakArgsSchema.parse(parsedJson);
      const habitName = normalizeHabitName(args.habitName);
      const streak = await getHabitStreak(habitName);
      return { habitName, streak };
    }

    case "logExpense": {
      const args = logExpenseArgsSchema.parse(parsedJson);
      const expense = await logExpenseEntry(args);
      return {
        success: true,
        id: expense.id,
        amountRupees: args.amountRupees,
        category: expense.category,
        description: expense.description,
      };
    }

    case "logLoanPayment": {
      const args = logLoanPaymentArgsSchema.parse(parsedJson);
      const payment = await logLoanPaymentEntry(args);
      const summary = await getFinanceSummary();
      return {
        success: true,
        id: payment.id,
        amountRupees: args.amountRupees,
        remainingDebtRupees: summary.loan.remainingBalanceRupees,
        percentPaid: summary.loan.percentPaid,
      };
    }

    case "getFinanceSummary": {
      const summary = await getFinanceSummary();
      return {
        loan: summary.loan,
        monthly: summary.monthly,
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
      const reminder = await createReminder(args);
      return {
        success: true,
        reminder: {
          id: reminder.id,
          message: reminder.message || reminder.title,
          dueAt: reminder.dueAt.toISOString(),
          recurrence: reminder.recurrence,
        },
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
): Promise<ToolLoopResult> {
  const currentMessages: LlmMessage[] = [...messages];
  const executedTools: ExecutedToolRecord[] = [];
  let hopCount = 0;
  let lastProvider = "unknown";
  let lastModel = "unknown";
  let totalLatencyMs = 0;

  while (hopCount < 4) {
    const completion = await executeLlmCompletion({
      tier: "reasoning",
      messages: currentMessages,
      tools: JARVIS_TOOLS,
      toolChoice: "auto",
      temperature: 0.7,
    });

    lastProvider = completion.provider;
    lastModel = completion.model;
    totalLatencyMs += completion.latencyMs;

    // If no tool calls requested, model provided final conversational reply
    if (!completion.toolCalls || completion.toolCalls.length === 0) {
      return {
        reply: completion.content,
        executedTools,
        provider: lastProvider,
        model: lastModel,
        latencyMs: totalLatencyMs,
      };
    }

    // Append assistant tool-call response
    currentMessages.push({
      role: "assistant",
      content: completion.content || null,
      tool_calls: completion.toolCalls,
    });

    // Execute each tool call and append tool result messages
    for (const toolCall of completion.toolCalls) {
      let result: unknown;
      let parsedArgs: Record<string, unknown> = {};

      try {
        parsedArgs = toolCall.function.arguments
          ? JSON.parse(toolCall.function.arguments)
          : {};
        result = await dispatchTool(
          toolCall.function.name,
          toolCall.function.arguments,
        );
      } catch (err) {
        result = {
          error:
            err instanceof Error
              ? err.message
              : "Tool parameter validation failed.",
        };
      }

      executedTools.push({
        name: toolCall.function.name,
        args: parsedArgs,
        result,
      });

      currentMessages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: JSON.stringify(result),
      });
    }

    hopCount++;
  }

  // Bounded cap reached (4 hops): force conversational synthesis without further tool calls
  const finalCompletion = await executeLlmCompletion({
    tier: "reasoning",
    messages: currentMessages,
    toolChoice: "none",
    temperature: 0.7,
  });

  totalLatencyMs += finalCompletion.latencyMs;

  return {
    reply: finalCompletion.content,
    executedTools,
    provider: finalCompletion.provider,
    model: finalCompletion.model,
    latencyMs: totalLatencyMs,
  };
}
