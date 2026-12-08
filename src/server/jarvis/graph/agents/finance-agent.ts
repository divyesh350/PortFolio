/**
 * @file finance-agent.ts
 * @description Scoped FinanceAgent specialist on Gemini 4 high (Groq 120B fallback).
 *              Reads paise totals + pending proposals and queues financial mutations
 *              strictly via `JarvisProposal` (only `executeProposal` writes ledger rows).
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { getFinanceSummary } from "../../finance-repository";
import { formatINR } from "../../money";
import { listPendingProposals } from "../../proposal-repository";
import {
  getAuthoritativeStateSnapshot,
  renderAuthoritativeStateBlock,
} from "../../state-snapshot-service";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

export const FINANCE_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "FinanceAgent",
  profile: "finance",
  allowedTools: [
    "logExpense",
    "logLoanPayment",
    "resetLoanPayments",
    "voidFinanceEntry",
    "executeProposal",
    "getFinanceSummary",
    "readSelfDossier",
  ],
  loadDomainContext: async (_state, _task, runtime) => {
    const canReadProposals =
      runtime.pendingProposals === undefined &&
      (!runtime.prisma || "jarvisProposal" in runtime.prisma);
    const [summary, fetchedPending] = await Promise.all([
      getFinanceSummary(runtime.prisma).catch(() => null),
      canReadProposals
        ? listPendingProposals(runtime.prisma).catch(() => [])
        : Promise.resolve(runtime.pendingProposals ?? []),
    ]);
    const pending = runtime.pendingProposals ?? fetchedPending;

    const loanText = summary?.loan.isConfigured
      ? `Principal ${summary.loan.totalPrincipalPaise ?? 0} paise (${formatINR(summary.loan.totalPrincipalRupees ?? 0)}), Paid ${summary.loan.totalPaidPaise} paise (${formatINR(summary.loan.totalPaidRupees)}), Remaining ${summary.loan.remainingBalancePaise ?? 0} paise (${formatINR(summary.loan.remainingBalanceRupees ?? 0)})`
      : `Loan principal unset; Paid ${summary?.loan.totalPaidPaise ?? 0} paise (${formatINR(summary?.loan.totalPaidRupees ?? 0)})`;

    const pendingText =
      pending.length > 0
        ? pending.map((p) => `- [${p.id}] (${p.kind}) ${p.summary}`).join("\n")
        : "- None pending";

    const authoritativeSnapshot = !runtime.prisma
      ? await getAuthoritativeStateSnapshot({
          pendingProposalsCount: pending.length,
        }).catch(() => null)
      : null;
    const authoritativeBlock = authoritativeSnapshot
      ? `\n\n${renderAuthoritativeStateBlock(authoritativeSnapshot)}`
      : "";

    return `Loan & Paise Totals:
${loanText}${authoritativeBlock}

Monthly Spend (${summary?.monthly.monthName ?? "Current"}):
Expenses: ${formatINR(summary?.monthly.totalExpensesRupees ?? 0)} | Loan payments: ${formatINR(summary?.monthly.loanPaymentsRupees ?? 0)}

Pending Proposals:
${pendingText}`;
  },
  buildSystemPrompt: ({
    state,
    domainContext,
    ragBlock,
    salutation = "Divyesh",
  }) => {
    const voiceRules =
      state.channel === "voice"
        ? `
Voice output rules:
- Reply in strictly under 45 spoken words (2 to 3 crisp, natural spoken sentences).
- NEVER use markdown, bullet lists, tables, asterisks, code blocks, or emojis.
- NEVER print internal database IDs.`
        : "";

    return `You are {{ASSISTANT_NAME}} FinanceAgent handling ${salutation}'s financial ledger and approval proposals.
CRITICAL RULES:
- \`logExpense\`, \`logLoanPayment\`, \`voidFinanceEntry\`, and \`resetLoanPayments\` ONLY queue a \`JarvisProposal\` for approval — NEVER claim a ledger entry was posted, voided, or reset unless \`executeProposal\` returned \`{ ok: true }\` in this turn.
- Always quote the exact rupee amount the user gave.
- Never invent rupee numbers or entry IDs not present in context or \`getFinanceSummary\`.
${voiceRules}

Recent Conversation:
${state.recentSummary || "None"}

${domainContext}${ragBlock ? `\n\nRetrieved Memory:\n${ragBlock}` : ""}`;
  },
};

export async function runFinanceAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(FINANCE_AGENT_CONFIG, state, config);
}
