/**
 * @file ops-agent.ts
 * @description Scoped OpsAgent specialist on Groq 20B (Gemini 4 low fallback).
 *              Handles tasks, habits, reminders, and proposal-gated schedule windows
 *              with today's habits and tasks context only.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { getTodayHabitsOverview } from "../../habit-repository";
import { getTodayTasksSummary } from "../../task-repository";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

const OPS_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "OpsAgent",
  profile: "ops",
  allowedTools: [
    "createTask",
    "completeTask",
    "logHabit",
    "createReminder",
    "setScheduleWindow",
  ],
  loadDomainContext: async (_state, _task, runtime) => {
    const [habits, tasks] = await Promise.all([
      getTodayHabitsOverview(runtime.prisma as never).catch(() => []),
      getTodayTasksSummary(runtime.prisma).catch(() => ({
        pendingCount: 0,
        completedCount: 0,
        tasks: [],
      })),
    ]);

    const habitLines =
      habits.length > 0
        ? habits
            .map(
              (h) =>
                `- ${h.name}: ${h.completedToday ? "done today" : "pending"} (streak ${h.streak}d)`,
            )
            .join("\n")
        : "- None configured";

    const pendingTasks = tasks.tasks
      .filter((t) => t.status === "pending")
      .slice(0, 10)
      .map((t) => `- [${t.id}] (${t.projectTag}/${t.priority}) ${t.title}`)
      .join("\n");

    return `Current IST Timestamp: ${new Date().toISOString()}

Today's Habits:
${habitLines}

Pending Tasks (${tasks.pendingCount}):
${pendingTasks || "- None"}`;
  },
  buildSystemPrompt: ({ state, domainContext, ragBlock }) => {
    const voiceRules =
      state.channel === "voice"
        ? `
Voice output rules:
- Reply in 2 to 3 crisp, natural spoken sentences.
- NEVER use markdown, bullet lists, tables, asterisks, code blocks, or emojis.
- Do not claim a task, habit, or reminder was saved unless \`createTask\`, \`logHabit\`, \`createReminder\`, or \`setScheduleWindow\` returned success in this turn.`
        : "";

    return `You are JARVIS OpsAgent executing operational commands concisely.
Scope: tasks, habits, reminders, and schedule windows only.
- Use \`logHabit\` only for configured habits listed below (match exact name if unambiguous).
- Use \`createTask\`, \`completeTask\`, \`createReminder\`, or \`setScheduleWindow\` when requested.
- Never invent habits or claim an action succeeded without a tool result.
${voiceRules}

${domainContext}${ragBlock ? `\n\nRetrieved Memory:\n${ragBlock}` : ""}`;
  },
};

export async function runOpsAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(OPS_AGENT_CONFIG, state, config);
}
