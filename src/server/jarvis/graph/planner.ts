/**
 * @file planner.ts
 * @description Pre-router (0ms deterministic fast paths) and Groq 20B structured
 *              planner with Gemini 4 low + local splitter fallbacks for LangGraph fan-out.
 *
 * @responsibilities
 * - Route voice chit-chat to `VoiceAgent`; route voice task/habit/reminder writes to `OpsAgent`.
 * - Let voice finance/research/strategy utterances fall through to the Groq planner.
 * - Route single habit/task commands straight to `OpsAgent` without calling the planner or embedder.
 * - Plan 1..N scoped specialist subtasks with Groq 20B structured output (Gemini 4 low fallback).
 * - Provide a deterministic local clause/keyword splitter if both planner LLMs are unavailable.
 * - Cap parallel fan-out tasks at `maxParallelAgents` (default 4).
 *
 * @dependencies
 * - @langchain/core/messages: HumanMessage, SystemMessage
 * - zod: Schema validation
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel
 * - src/server/jarvis/graph/state.ts: JarvisChannel, PlannedTask, RouteEntryMode, SpecialistAgentName
 *
 * @usedBy
 * - src/server/jarvis/graph/workflow.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { createRoutedChatModel } from "../router/model-factory";
import type { ThinkingLevel } from "../router/gemini-hydrogen";
import type {
  JarvisChannel,
  JarvisGraphRuntimeContext,
  PlannedTask,
  RouteEntryMode,
  SpecialistAgentName,
} from "./state";

const PLANNER_AGENTS = [
  "OpsAgent",
  "FinanceAgent",
  "ResearchAgent",
  "BrainAgent",
  "StrategyAgent",
] as const;

const plannedTaskSchema = z.object({
  id: z.string().min(1),
  agent: z.enum(PLANNER_AGENTS),
  label: z.string().min(2).max(60).optional(),
  instruction: z.string().min(2),
  thinkingLevel: z.enum(["low", "medium", "high", "xhigh"]).default("low"),
  needsRag: z.boolean().default(false),
});

export const plannerOutputSchema = z.object({
  tasks: z.array(plannedTaskSchema).min(1).max(4),
});

const MULTI_CLAUSE_RE = /\b(and|also|then)\b|[,;+&]/i;
const MONEY_OR_PROPOSAL_RE =
  /[₹$]|\b(rs|inr|rupees?|expense|spent|paid|loan|emi|budget|cost|price|void|reset|approve|confirm|finance|balance|summary)\b/i;
const RESEARCH_VERB_RE =
  /\b(search|look\s*up|google|find\s+online|scrape|docs?|documentation|latest|news|browse|url|https?:)\b/i;
const BRAIN_OR_STRATEGY_RE =
  /\b(strategy|review|career|interview|remember|memory|persona|brain|goal|roadmap|system\s+design|why|history|compare|advice|what\s+did\s+we)\b/i;
const SINGLE_OPS_ACTION_RE =
  /^(?:please\s+)?(?:log|mark|complete|finish|done|check|add|create|remind)\b/i;
const HABIT_SUFFIX_RE = /\b(?:done|completed|logged)\b$/i;
const VOICE_OPS_READ_RE =
  /\b(?:what|which|how\s+many|list|show|tell\s+me)\b[\s\S]{0,40}\b(?:tasks?|todos?|habits?|reminders?)\b|\b(?:tasks?|todos?|habits?|reminders?)\b[\s\S]{0,40}\b(?:do\s+i\s+have|are\s+there|pending|left)\b/i;

function isVoiceOpsWrite(clean: string, definedHabitNames: string[]): boolean {
  if (VOICE_OPS_READ_RE.test(clean)) {
    return false;
  }

  const lower = clean.toLowerCase();
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const hasOpsNoun =
    /\b(task|todo|habit|reminder|remind|gym|workout)\b/i.test(clean) ||
    matchesHabitName;
  const hasWriteVerb =
    SINGLE_OPS_ACTION_RE.test(clean) ||
    /\bremind\s+me\s+to\b/i.test(clean) ||
    /\b(?:please\s+)?(?:can\s+you\s+)?(?:create|add|make|schedule)\b/i.test(
      clean,
    );

  if (!hasWriteVerb || !hasOpsNoun) {
    return false;
  }

  return true;
}

function defaultThinkingLevelForAgent(
  agent: SpecialistAgentName,
): ThinkingLevel {
  switch (agent) {
    case "VoiceAgent":
    case "OpsAgent":
      return "low";
    case "ResearchAgent":
      return "medium";
    case "FinanceAgent":
    case "BrainAgent":
      return "high";
    case "StrategyAgent":
      return "xhigh";
  }
}

function defaultLabelForTask(
  agent: SpecialistAgentName,
  instruction: string,
): string {
  const clean = instruction.replace(/\s+/g, " ").trim();
  const short = clean.length > 34 ? `${clean.slice(0, 31)}...` : clean;
  return `${agent.replace("Agent", "")}: ${short}`;
}

/**
 * Zero-latency deterministic pre-router running before the Groq 20B planner.
 */
export function preRouteTurn(
  userInput: string,
  channel: JarvisChannel,
  definedHabitNames: string[] = [],
): { entry: RouteEntryMode; tasks: PlannedTask[] } | null {
  const clean = userInput.trim();
  if (!clean) return null;

  if (channel === "voice") {
    if (
      MONEY_OR_PROPOSAL_RE.test(clean) ||
      RESEARCH_VERB_RE.test(clean) ||
      BRAIN_OR_STRATEGY_RE.test(clean)
    ) {
      return null;
    }

    if (isVoiceOpsWrite(clean, definedHabitNames)) {
      return {
        entry: "pre_router_ops",
        tasks: [
          {
            id: "task_ops_voice_1",
            agent: "OpsAgent",
            label: defaultLabelForTask("OpsAgent", clean),
            instruction: clean,
            thinkingLevel: "low",
            needsRag: false,
          },
        ],
      };
    }

    return {
      entry: "pre_router_voice",
      tasks: [
        {
          id: "task_voice_1",
          agent: "VoiceAgent",
          label: "Voice reply",
          instruction: clean,
          thinkingLevel: "low",
          needsRag: false,
        },
      ],
    };
  }

  if (
    MULTI_CLAUSE_RE.test(clean) ||
    MONEY_OR_PROPOSAL_RE.test(clean) ||
    RESEARCH_VERB_RE.test(clean) ||
    BRAIN_OR_STRATEGY_RE.test(clean)
  ) {
    return null;
  }

  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const lower = clean.toLowerCase();
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const looksLikeOpsCommand =
    SINGLE_OPS_ACTION_RE.test(clean) ||
    (matchesHabitName && (wordCount <= 5 || HABIT_SUFFIX_RE.test(clean))) ||
    /\b(task|todo|habit|reminder|remind|gym|workout)\b/i.test(clean);

  if (looksLikeOpsCommand && wordCount <= 12) {
    return {
      entry: "pre_router_ops",
      tasks: [
        {
          id: "task_ops_1",
          agent: "OpsAgent",
          label: defaultLabelForTask("OpsAgent", clean),
          instruction: clean,
          thinkingLevel: "low",
          needsRag: false,
        },
      ],
    };
  }

  return null;
}

/**
 * Local deterministic clause splitter fallback when Groq 20B and Gemini 4 are unavailable.
 */
export function splitAndPlanLocally(
  userInput: string,
  maxParallelAgents = 4,
): PlannedTask[] {
  const cap = Math.max(1, Math.min(4, maxParallelAgents));
  const rawClauses = userInput
    .split(/\s*(?:,|;|\band\b|\bthen\b)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const clauses = rawClauses.length > 0 ? rawClauses : [userInput.trim()];

  const tasks: PlannedTask[] = clauses.slice(0, cap).map((clause, idx) => {
    let agent: SpecialistAgentName = "OpsAgent";
    if (MONEY_OR_PROPOSAL_RE.test(clause)) {
      agent = "FinanceAgent";
    } else if (RESEARCH_VERB_RE.test(clause)) {
      agent = "ResearchAgent";
    } else if (/\b(persona|memory|remember|fact|brain)\b/i.test(clause)) {
      agent = "BrainAgent";
    } else if (
      /\b(strategy|review|career|interview|system\s+design|roadmap|sunday)\b/i.test(
        clause,
      )
    ) {
      agent = "StrategyAgent";
    }

    const needsRag =
      agent === "BrainAgent" ||
      agent === "StrategyAgent" ||
      /\b(remember|last\s+time|history|previous|what\s+did\s+we)\b/i.test(
        clause,
      );

    return {
      id: `task_${idx + 1}`,
      agent,
      label: defaultLabelForTask(agent, clause),
      instruction: clause,
      thinkingLevel: defaultThinkingLevelForAgent(agent),
      needsRag,
    };
  });

  return tasks;
}

function normalizePlannedTasks(
  tasks: Array<{
    id: string;
    agent: SpecialistAgentName;
    label?: string;
    instruction: string;
    thinkingLevel?: ThinkingLevel;
    needsRag?: boolean;
  }>,
  maxParallelAgents: number,
): PlannedTask[] {
  const cap = Math.max(1, Math.min(4, maxParallelAgents));
  return tasks.slice(0, cap).map((t, idx) => {
    const needsRag =
      t.agent === "BrainAgent" || t.agent === "StrategyAgent"
        ? true
        : t.agent === "ResearchAgent" || t.agent === "VoiceAgent"
          ? false
          : Boolean(t.needsRag);

    return {
      id: t.id?.trim() || `task_${idx + 1}`,
      agent: t.agent,
      label: t.label?.trim() || defaultLabelForTask(t.agent, t.instruction),
      instruction: t.instruction.trim(),
      thinkingLevel: t.thinkingLevel ?? defaultThinkingLevelForAgent(t.agent),
      needsRag,
    };
  });
}

/**
 * Plans specialist subtasks using Groq 20B structured output (Gemini 4 low fallback,
 * then deterministic local clause splitter).
 */
export async function planTurnTasks(
  userInput: string,
  recentSummary: string,
  ctx: JarvisGraphRuntimeContext,
): Promise<{ entry: RouteEntryMode; tasks: PlannedTask[] }> {
  const pre = preRouteTurn(userInput, "web", ctx.definedHabitNames);
  if (pre) {
    return pre;
  }

  const maxParallel = Math.max(1, Math.min(4, ctx.maxParallelAgents || 4));

  if (ctx.plannerFn) {
    const custom = await ctx.plannerFn({
      userInput,
      recentSummary,
      maxParallelAgents: maxParallel,
    });
    return {
      entry: "planner",
      tasks: normalizePlannedTasks(custom, maxParallel),
    };
  }

  const systemPrompt = `You are the JARVIS task planner. Decompose the user's message into 1 to ${maxParallel} independent specialist subtasks.
Available specialists:
- OpsAgent (thinkingLevel: "low"): habits (configured: ${ctx.definedHabitNames.join(", ") || "none"}), tasks, reminders, schedule windows.
- FinanceAgent (thinkingLevel: "high"): expenses, loan payments, finance summary, voiding, resetting, approving proposals.
- ResearchAgent (thinkingLevel: "medium"): live web search, documentation lookup, scraping URLs. NEVER needsRag.
- BrainAgent (thinkingLevel: "high"): personal memories, historical facts, persona config or revisions. ALWAYS needsRag: true.
- StrategyAgent (thinkingLevel: "xhigh"): Sunday review, career prep, Mezudion strategy, system design, multi-domain advice. ALWAYS needsRag: true.

Rules:
- Split independent domains into parallel tasks (e.g. habit + expense + web search -> 3 tasks).
- Set needsRag: false for transactional tasks, expenses, habits, and pure web search.
- Set needsRag: true ONLY when historical memory or personal background is needed.`;

  try {
    const createModel = ctx.createModelFn ?? createRoutedChatModel;
    const { model } = await createModel("planner", {
      agentName: "planner",
      structuredSchema: plannerOutputSchema,
      resolvedKeys: ctx.resolvedKeys,
      temperature: 0,
    });

    const parsed = (await model.invoke([
      new SystemMessage(systemPrompt),
      new HumanMessage(
        recentSummary
          ? `Recent summary:\n${recentSummary}\n\nUser input: ${userInput}`
          : userInput,
      ),
    ])) as z.infer<typeof plannerOutputSchema>;

    if (parsed?.tasks && parsed.tasks.length > 0) {
      return {
        entry: "planner",
        tasks: normalizePlannedTasks(parsed.tasks, maxParallel),
      };
    }
  } catch {
    // Fall back to local clause/keyword splitter so turns never die.
  }

  return {
    entry: "planner",
    tasks: splitAndPlanLocally(userInput, maxParallel),
  };
}
