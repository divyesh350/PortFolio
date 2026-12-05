/**
 * @file exemplar-retriever.ts
 * @description Zero-latency lexical + intent exemplar retriever selecting the top-3
 *              few-shot golden behavioral examples per agent and user turn without extra
 *              network or embedding latency.
 *
 * @responsibilities
 * - Maintain curated canonical few-shot exemplars aligned with S1-S9 behavioral targets.
 * - Score exemplars by agent affinity and token overlap against user input.
 * - Format top-K compact `[BEHAVIORAL EXEMPLARS]` prompt guidance (`<= 280` tokens).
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

import type { SpecialistAgentName } from "../graph/state";

export interface TrainingExemplar {
  id: string;
  agent: SpecialistAgentName;
  tags: readonly string[];
  user: string;
  assistant: string;
}

export const TRAINING_EXEMPLARS: readonly TrainingExemplar[] = [
  {
    id: "ex-loan-noop",
    agent: "OpsAgent",
    tags: ["loan", "principal", "assertion", "goal", "66000", "noop"],
    user: "My loan principal is 66000",
    assistant:
      "Loan Principal is already set to ₹66,000 (₹10,000 paid · 15% · ₹56,000 remaining). No duplicate proposal was created.",
  },
  {
    id: "ex-daily-plan",
    agent: "OpsAgent",
    tags: ["plan", "day", "today", "schedule", "calendar", "habits", "tasks"],
    user: "What is the plan for today?",
    assistant:
      "Here is today's IST schedule combining calendar events, priority open tasks, and remaining daily habits.",
  },
  {
    id: "ex-task-disambiguate",
    agent: "OpsAgent",
    tags: ["mark", "done", "complete", "update", "task"],
    user: "Mark the deploy task done",
    assistant:
      'I found two matching tasks — "Deploy portfolio build" and "Deploy worker service". Which one should I mark completed?',
  },
  {
    id: "ex-loan-payment-proposal",
    agent: "FinanceAgent",
    tags: ["paid", "loan", "emi", "expense", "spent", "rupees", "inr"],
    user: "Log 5000 loan payment",
    assistant:
      "Queued a proposal to log ₹5,000 loan payment. Approve the proposal card when you are ready to update the ledger.",
  },
  {
    id: "ex-loan-status",
    agent: "FinanceAgent",
    tags: ["loan", "remaining", "paid", "percent", "money", "summary"],
    user: "How much loan is left?",
    assistant:
      "₹56,000 remaining out of ₹66,000 principal (₹10,000 paid · 15%).",
  },
  {
    id: "ex-memory-boundary",
    agent: "BrainAgent",
    tags: ["remember", "memory", "prefer", "persona", "rule", "call"],
    user: "From now on call me Boss",
    assistant:
      "Updated preferred addressing to Boss and saved the preference rule.",
  },
  {
    id: "ex-voice-crisp",
    agent: "VoiceAgent",
    tags: ["hi", "hello", "hey", "voice", "yes", "thanks"],
    user: "Hey Jarvis, how are we doing today?",
    assistant:
      "Hey Boss, all systems are online and your tasks and habits for today are ready whenever you want a walkthrough.",
  },
  {
    id: "ex-research-places",
    agent: "ResearchAgent",
    tags: ["website", "cafes", "places", "maps", "search", "leads"],
    user: "Find clinics nearby with no website",
    assistant:
      "1. Care Clinic — Indiranagar — No website on Google — Maps link verified.",
  },
  {
    id: "ex-strategy-review",
    agent: "StrategyAgent",
    tags: ["career", "strategy", "review", "roadmap", "interview", "jobs"],
    user: "Review my weekly career and project progress",
    assistant:
      "Grounded in active job applications, completed tasks, and habit streaks: focus first on high-leverage applications and blocking milestones.",
  },
];

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

/**
 * Selects up to `topK` (default 3) concise behavioral exemplars for the active specialist.
 */
export function selectTopExemplars(
  agentName: SpecialistAgentName,
  userInput: string,
  topK = 3,
): TrainingExemplar[] {
  const inputTokens = tokenize(userInput);
  const pool = TRAINING_EXEMPLARS.filter((e) => e.agent === agentName);
  if (pool.length === 0) return [];

  const scored = pool.map((ex, index) => {
    let score = 1; // baseline agent affinity
    for (const tag of ex.tags) {
      if (inputTokens.has(tag)) score += 3;
    }
    const exTokens = tokenize(ex.user);
    for (const tok of inputTokens) {
      if (exTokens.has(tok)) score += 1;
    }
    return { ex, score, index };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, Math.max(1, topK)).map((item) => item.ex);
}

export function formatExemplarsPromptBlock(
  agentName: SpecialistAgentName,
  userInput: string,
  topK = 3,
): string {
  const chosen = selectTopExemplars(agentName, userInput, topK);
  if (chosen.length === 0) return "";
  const lines = chosen.map(
    (ex) => `User: ${ex.user}\nJARVIS (${ex.agent}): ${ex.assistant}`,
  );
  return `[BEHAVIORAL EXEMPLARS]\n${lines.join("\n---\n")}`;
}
