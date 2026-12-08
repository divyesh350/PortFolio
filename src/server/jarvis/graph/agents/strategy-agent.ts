/**
 * @file strategy-agent.ts
 * @description Scoped StrategyAgent specialist on Gemini 4 xhigh (mapped to high on argon;
 *              Groq 120B fallback). Operates with zero ledger tools, combining rolling summary,
 *              compact KPIs, and top 5 compressed Hybrid RAG chunks for reviews & career/system prep.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { getFinanceSummary } from "../../finance-repository";
import { getTodayHabitsOverview } from "../../habit-repository";
import { getJobFunnelMetrics } from "../../job-repository";
import { formatINR } from "../../money";
import { getTodayTasksSummary } from "../../task-repository";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

export const STRATEGY_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "StrategyAgent",
  profile: "strategy",
  allowedTools: [],
  defaultTopK: 5,
  includeMasterDossier: true,
  loadDomainContext: async (_state, _task, runtime) => {
    const [finance, habits, tasks, jobs] = await Promise.all([
      getFinanceSummary(runtime.prisma).catch(() => null),
      getTodayHabitsOverview(runtime.prisma as never).catch(() => []),
      getTodayTasksSummary(runtime.prisma).catch(() => ({
        pendingCount: 0,
        completedCount: 0,
        tasks: [],
      })),
      getJobFunnelMetrics().catch(() => null),
    ]);

    const doneHabits = habits.filter((h) => h.completedToday).length;
    const loanSummary = finance?.loan.isConfigured
      ? `Paid ${formatINR(finance.loan.totalPaidRupees)}, Remaining ${formatINR(finance.loan.remainingBalanceRupees ?? 0)} (${finance.loan.percentPaid ?? 0}%)`
      : "Loan principal unset";
    const jobSummary = jobs
      ? `Total ${jobs.metrics.total} (Applied ${jobs.metrics.applied}, Interview ${jobs.metrics.interview}, Offer ${jobs.metrics.offer})`
      : "Unavailable";

    return [
      `Loan KPI: ${loanSummary}`,
      `Monthly Spend: ${formatINR(finance?.monthly.totalExpensesRupees ?? 0)}`,
      `Habits Today: ${doneHabits}/${habits.length}`,
      `Tasks: ${tasks.pendingCount} pending, ${tasks.completedCount} completed`,
      `Career Pipeline: ${jobSummary}`,
    ].join("\n");
  },
  buildSystemPrompt: ({
    state,
    domainContext,
    ragBlock,
    salutation = "Divyesh",
  }) =>
    `You are {{ASSISTANT_NAME}} StrategyAgent guiding ${salutation} on Sunday reviews, career execution, Mezudion strategy, and system design prep.
- Deliver structured, decisive, high-leverage analysis grounded strictly in the KPIs, rolling summary, and retrieved memory.
- Never fabricate stored targets, rupee amounts, or pipeline counts.

Compact KPIs:
${domainContext}

Rolling Summary:
${state.recentSummary || "None"}

Hybrid RAG Memory (top 5, <= 450 tokens):
${ragBlock || "- No matching active memory chunks (>= 0.68 similarity)."}`,
};

export async function runStrategyAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(STRATEGY_AGENT_CONFIG, state, config);
}
