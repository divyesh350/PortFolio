/**
 * @file voice-agent.ts
 * @description Scoped VoiceAgent specialist for Live Call and Telegram voice notes.
 *              Runs with zero tools on Gemini 4 low (Groq 20B fallback), using the
 *              rolling summary and compact hot-cache KPIs for 3-4 spoken sentences.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { formatINR } from "../../money";
import { getTodayHabitsOverview } from "../../habit-repository";
import { getTodayTasksSummary } from "../../task-repository";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

const VOICE_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "VoiceAgent",
  profile: "voice",
  allowedTools: [],
  loadDomainContext: async (_state, _task, runtime) => {
    const compact = runtime.hotContext?.compactProfile;
    const [habits, tasks] = await Promise.all([
      getTodayHabitsOverview(runtime.prisma as never).catch(() => []),
      getTodayTasksSummary(runtime.prisma).catch(() => ({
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
  }) => `You are JARVIS speaking aloud on a live voice call.
Reply in 3 to 4 crisp, natural spoken sentences.
NEVER use markdown, bullet lists, tables, asterisks, code blocks, or emojis.
Do not invent numbers or claims outside the KPIs and summary below.
You have NO tools. Never claim you created, completed, logged, or changed tasks, habits, reminders, expenses, or loan entries.

Rolling Summary:
${state.recentSummary || "No recent conversation summary."}

Compact KPIs:
${domainContext}`,
};

export async function runVoiceAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(VOICE_AGENT_CONFIG, state, config);
}
