/**
 * @file voice-agent.ts
 * @description Scoped VoiceAgent specialist for Live Call and Telegram voice notes.
 *              Runs with zero tools on Groq LPU non-reasoning primary (`qwen/qwen3.8-27b`,
 *              `llama-3.1-8b-instant` / Gemini 4 low fallback), consuming hot-cache KPIs
 *              with zero Neon queries on cache hit.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import {
  formatAssistantIdentityDirective,
  interpolateAssistantName,
} from "../../default-persona";
import { formatINR } from "../../money";
import { getTodayHabitsOverview } from "../../habit-repository";
import { getTodayTasksSummary } from "../../task-repository";
import { getIstDateKey } from "../../usage-log";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

const VOICE_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "VoiceAgent",
  profile: "voice",
  allowedTools: [],
  loadDomainContext: async (_state, _task, runtime) => {
    const compact = runtime.hotContext?.compactProfile;
    const todayIst = getIstDateKey();
    const hasCachedHabits =
      compact?.todayHabitsOverview !== undefined &&
      compact?.habitsIstDate === todayIst;
    const hasCachedTasks = compact?.pendingTaskCounts !== undefined;

    const [habits, tasks] = await Promise.all([
      hasCachedHabits
        ? Promise.resolve(compact!.todayHabitsOverview!)
        : getTodayHabitsOverview(runtime.prisma as never).catch(() => []),
      hasCachedTasks
        ? Promise.resolve({
            pendingCount: compact!.pendingTaskCounts!.pendingCount,
            completedCount: compact!.pendingTaskCounts!.completedCount,
            tasks: [],
          })
        : getTodayTasksSummary(runtime.prisma).catch(() => ({
            pendingCount: 0,
            completedCount: 0,
            tasks: [],
          })),
    ]);

    const doneHabits = habits.filter((h) => h.completedToday).length;
    const loanLine = compact?.loanConfigured
      ? `Paid ${formatINR((compact.debtPaidPaise ?? 0) / 100)}, remaining ${formatINR((compact.debtRemainingPaise ?? 0) / 100)} (${compact.percentPaid ?? 0}%)`
      : "Loan target unset";

    return [
      `Loan KPI: ${loanLine}`,
      `Today's habits: ${doneHabits}/${habits.length} done`,
      `Tasks: ${tasks.pendingCount} pending, ${tasks.completedCount} completed`,
    ].join("\n");
  },
  buildSystemPrompt: ({
    state,
    domainContext,
    salutation = "Divyesh",
    assistantName,
  }) =>
    interpolateAssistantName(
      `${formatAssistantIdentityDirective("{{ASSISTANT_NAME}}")}
You are {{ASSISTANT_NAME}} speaking aloud on a live voice call with ${salutation}.
Reply in 3 to 4 crisp, natural spoken sentences.
NEVER use markdown, bullet lists, tables, asterisks, code blocks, or emojis.
Do not invent numbers or claims outside the KPIs and summary below.
You have NO tools. Never claim you created, completed, logged, or changed tasks, habits, reminders, expenses, or loan entries.
Transcript Integrity Rule: Never invent meaning or silently execute a mutation if a spoken word, proper noun, or rupee number looks misheard or out of context (for example, 'load amount' vs 'loan amount'). Echo what you heard in one short sentence and ask ${salutation} to confirm.

Rolling Summary:
${state.recentSummary || "No recent conversation summary."}

Compact KPIs:
${domainContext}`,
      assistantName,
    ),
};

export async function runVoiceAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(VOICE_AGENT_CONFIG, state, config);
}
