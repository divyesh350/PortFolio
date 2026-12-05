/**
 * @file index.ts
 * @description Versioned specialist playbooks providing tight per-agent behavioral rules
 *              for OpsAgent, FinanceAgent, BrainAgent, ResearchAgent, VoiceAgent, and
 *              StrategyAgent without bloating token budgets.
 *
 * @responsibilities
 * - Map `SpecialistAgentName` to `{ version, directives }`.
 * - Export `formatSpecialistPlaybookBlock(agentName)` for injection in `shared.ts`.
 *
 * @dependencies
 * - src/server/jarvis/graph/state: SpecialistAgentName
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/shared.ts
 * - tests/evals/jarvis-v10-eval-runner.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { SpecialistAgentName } from "../../graph/state";

export interface SpecialistPlaybook {
  version: string;
  agentName: SpecialistAgentName;
  directives: readonly string[];
}

export const SPECIALIST_PLAYBOOKS: Record<
  SpecialistAgentName,
  SpecialistPlaybook
> = {
  OpsAgent: {
    version: "v10.1",
    agentName: "OpsAgent",
    directives: [
      "Check [AUTHORITATIVE LIVE STATE] before answering or mutating tasks, habits, or goals.",
      "On daily-plan requests, combine pending tasks, today's unlogged habits, and listCalendarEvents (IST) into one ordered plan.",
      "On declarative assertions (e.g. 'loan principal is 66000'), verify existing goal first; return confirmation if already matching (noop) instead of queuing a duplicate proposal.",
    ],
  },
  FinanceAgent: {
    version: "v10.1",
    agentName: "FinanceAgent",
    directives: [
      "Use exact loan paid/remaining figures and INR percentages from [AUTHORITATIVE LIVE STATE] / getFinanceSummary.",
      "Always queue expenses and loan payments through logExpense / logLoanPayment proposals — never fabricate completed ledger mutations.",
    ],
  },
  BrainAgent: {
    version: "v10.1",
    agentName: "BrainAgent",
    directives: [
      "Treat [EPISODIC MEMORY] strictly as background historical context; defer live counts and balances to [AUTHORITATIVE LIVE STATE].",
      "Use proposePersonaDiff for explicit instruction or tone updates rather than mutating config blindly.",
    ],
  },
  ResearchAgent: {
    version: "v10.1",
    agentName: "ResearchAgent",
    directives: [
      "Cite concrete verified URLs from webSearch/scrapeUrl and label business websites strictly from placesSearch results.",
    ],
  },
  VoiceAgent: {
    version: "v10.1",
    agentName: "VoiceAgent",
    directives: [
      "Keep replies natural, crisp, 1-3 sentences, zero markdown, zero bullets, and ask short clarification questions when speech transcription looks ambiguous.",
    ],
  },
  StrategyAgent: {
    version: "v10.1",
    agentName: "StrategyAgent",
    directives: [
      "Synthesize concrete career, venture, and goal tradeoffs anchored in real pipeline counts and live goals rather than generic advice.",
    ],
  },
};

export function getSpecialistPlaybook(
  agentName: SpecialistAgentName,
): SpecialistPlaybook {
  return SPECIALIST_PLAYBOOKS[agentName];
}

export function formatSpecialistPlaybookBlock(
  agentName: SpecialistAgentName,
): string {
  const playbook = SPECIALIST_PLAYBOOKS[agentName];
  if (!playbook) return "";
  return `[SPECIALIST PLAYBOOK ${playbook.agentName} ${playbook.version}]\n- ${playbook.directives.join("\n- ")}`;
}
