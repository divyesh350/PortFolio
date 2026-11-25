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

const MULTI_CLAUSE_RE = /\b(and|also|then)\b|(?<!\d),(?!\d)|[;+&]/i;
const MONEY_OR_PROPOSAL_RE =
  /[₹$]|\b(rs|inr|rupees?|expense|spent|paid|loan|emi|budget|cost|price|void|reset|approve|confirm|finance|balance|summary)\b/i;
const RESEARCH_VERB_RE =
  /\b(search|look\s*up|google|find\s+online|scrape|docs?|documentation|latest|news|browse|url|https?:)\b/i;
const BRAIN_OR_STRATEGY_RE =
  /\b(strategy|review|career|interview|remember|memory|persona|brain|goal|roadmap|system\s+design|why|history|compare|advice|what\s+did\s+we)\b/i;
const SINGLE_OPS_ACTION_RE =
  /^(?:please\s+)?(?:log|mark|complete|finish|done|check|add|create|remind|set|start|track)\b/i;
const HABIT_SUFFIX_RE = /\b(?:done|completed|logged)\b$/i;
const VOICE_OPS_READ_RE =
  /\b(?:what|which|how\s+many|list|show|tell\s+me)\b[\s\S]{0,40}\b(?:tasks?|todos?|habb?its?|reminders?)\b|\b(?:tasks?|todos?|habb?its?|reminders?)\b[\s\S]{0,40}\b(?:do\s+i\s+have|are\s+there|pending|left)\b/i;
const SHORT_CONFIRMATION_RE = /^(?:yes|yeah|yep|sure|ok|okay|do\s+it)[.!\s]*$/i;
const RECENT_OFFER_TOPIC_RE = /\b(habb?its?|reminders?|targets?|goals?)\b/i;
const STRATEGY_OR_MEMORY_TARGET_EXCLUSION_RE =
  /\b(strategy|career|interview|roadmap|system\s+design|remember|memory|what\s+did\s+we|history|advice)\b/i;
const TARGET_SLOT_RE =
  /\b(?:income\s+(?:target|goal)|monthly\s+income|loan\s+principal|monthly\s+loan\s+target|loan\s+(?:target|goal)|family\s+support|relocation)\b|\b(?:set|change|update|save)\b[\s\S]{0,30}\b(?:my\s+|the\s+)?(?:targets?|goals?|income)\b|\b(?:what(?:'s|\s+is)|show|check|tell\s+me)\b[\s\S]{0,30}\b(?:my\s+|the\s+)?(?:income\s+target|monthly\s+income|loan\s+principal|monthly\s+loan\s+target|loan\s+target|family\s+support|relocation|target)\b/i;

function stripNumericCommas(text: string): string {
  return text.replace(/(\d),(?=\d)/g, "$1");
}

function stripConversationalCommaFillers(text: string): string {
  return text
    .replace(
      /^(?:(?:hi|hello|hey|ok|okay|alright|sure|well|so|jarvis|please)(?:\s+jarvis)?)\s*,\s+/i,
      "",
    )
    .replace(/,\s*(?:please|thanks|thank\s+you|jarvis)([.!?]*)$/i, "$1");
}

function isMultiClause(clean: string): boolean {
  return MULTI_CLAUSE_RE.test(
    stripConversationalCommaFillers(stripNumericCommas(clean)),
  );
}

function matchesTargetSlot(clean: string): boolean {
  if (STRATEGY_OR_MEMORY_TARGET_EXCLUSION_RE.test(clean)) {
    return false;
  }
  return TARGET_SLOT_RE.test(clean);
}

/**
 * True when the latest assistant line in the rolling summary is an actionable offer.
 */
export function hasLatestAssistantOffer(recentSummary: string): boolean {
  const lines = recentSummary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!/^(?:jarvis|assistant):/i.test(line)) continue;
    return RECENT_OFFER_TOPIC_RE.test(line);
  }
  return false;
}

function extractOfferQuote(recentSummary: string): string {
  const lines = recentSummary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!/^(?:jarvis|assistant):/i.test(line)) continue;
    if (!RECENT_OFFER_TOPIC_RE.test(line)) continue;
    const stripped = line.replace(/^(?:jarvis|assistant):\s*/i, "").trim();
    return stripped.length > 320 ? `${stripped.slice(0, 317)}...` : stripped;
  }
  return "";
}

function isOpsWriteCommand(
  clean: string,
  definedHabitNames: string[],
): boolean {
  if (VOICE_OPS_READ_RE.test(clean)) {
    return false;
  }

  const lower = clean.toLowerCase();
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const hasOpsNoun =
    /\b(tasks?|todos?|habb?its?|reminders?|remind|gym|workout)\b/i.test(
      clean,
    ) || matchesHabitName;
  const hasWriteVerb =
    SINGLE_OPS_ACTION_RE.test(clean) ||
    /\bremind\s+me\s+to\b/i.test(clean) ||
    /\b(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:create|add|make|schedule|set|start|track|log|mark|complete|finish)\b/i.test(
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
  recentSummary = "",
): { entry: RouteEntryMode; tasks: PlannedTask[] } | null {
  const clean = userInput.trim();
  if (!clean) return null;

  const multiClause = isMultiClause(clean);
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const taskId = channel === "voice" ? "task_ops_voice_1" : "task_ops_1";

  // Mixed clauses stay on the planner so multi-domain turns split properly.
  if (multiClause) {
    if (channel === "voice") {
      const hasDomainSignal =
        matchesTargetSlot(clean) ||
        isOpsWriteCommand(clean, definedHabitNames) ||
        MONEY_OR_PROPOSAL_RE.test(clean) ||
        RESEARCH_VERB_RE.test(clean) ||
        BRAIN_OR_STRATEGY_RE.test(clean);
      if (hasDomainSignal) {
        return null;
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
    return null;
  }

  // Short confirmation following only the latest assistant offer line (not older summary context).
  if (
    SHORT_CONFIRMATION_RE.test(clean) &&
    hasLatestAssistantOffer(recentSummary)
  ) {
    const quotedOffer = extractOfferQuote(recentSummary);
    if (!quotedOffer) {
      if (channel === "voice") {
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
      return null;
    }
    const instruction = `The user confirmed "${clean}" in response to your previous offer: "${quotedOffer}". Execute that action now with the matching tool (saveLifeGoal, addHabitDefinition, createReminder, or createTask) instead of asking again.`;
    return {
      entry: "pre_router_ops",
      tasks: [
        {
          id: taskId,
          agent: "OpsAgent",
          label: defaultLabelForTask("OpsAgent", quotedOffer),
          instruction,
          thinkingLevel: "low",
          needsRag: false,
        },
      ],
    };
  }

  // Single-clause targets, habit writes, task writes, and reminder writes route directly to OpsAgent.
  const lower = clean.toLowerCase();
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const isShortDefinedHabitPing =
    matchesHabitName && (wordCount <= 5 || HABIT_SUFFIX_RE.test(clean));

  if (
    matchesTargetSlot(clean) ||
    isOpsWriteCommand(clean, definedHabitNames) ||
    isShortDefinedHabitPing
  ) {
    if (channel === "voice" || wordCount <= 20) {
      return {
        entry: "pre_router_ops",
        tasks: [
          {
            id: taskId,
            agent: "OpsAgent",
            label: defaultLabelForTask("OpsAgent", clean),
            instruction: clean,
            thinkingLevel: "low",
            needsRag: false,
          },
        ],
      };
    }
  }

  if (channel === "voice") {
    if (
      MONEY_OR_PROPOSAL_RE.test(clean) ||
      RESEARCH_VERB_RE.test(clean) ||
      BRAIN_OR_STRATEGY_RE.test(clean)
    ) {
      return null;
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
    MONEY_OR_PROPOSAL_RE.test(clean) ||
    RESEARCH_VERB_RE.test(clean) ||
    BRAIN_OR_STRATEGY_RE.test(clean)
  ) {
    return null;
  }

  if (
    wordCount <= 12 &&
    /\b(tasks?|todos?|habb?its?|reminders?|remind|gym|workout)\b/i.test(clean)
  ) {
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
    .split(/\s*(?:(?<!\d),(?!\d)|;|\band\b|\bthen\b)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const clauses = rawClauses.length > 0 ? rawClauses : [userInput.trim()];

  const tasks: PlannedTask[] = clauses.slice(0, cap).map((clause, idx) => {
    let agent: SpecialistAgentName = "OpsAgent";
    if (matchesTargetSlot(clause) || isOpsWriteCommand(clause, [])) {
      agent = "OpsAgent";
    } else if (MONEY_OR_PROPOSAL_RE.test(clause)) {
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
  const pre = preRouteTurn(
    userInput,
    "web",
    ctx.definedHabitNames,
    recentSummary,
  );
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
- OpsAgent (thinkingLevel: "low"): stored targets and goals (income target, monthly income, loan principal, monthly loan target, family support, relocation), creating or logging habits (configured: ${ctx.definedHabitNames.join(", ") || "none"}), tasks, reminders, and schedule windows.
- FinanceAgent (thinkingLevel: "high"): ledger writes and queries (expenses, loan payments, finance summary, voiding, resetting, approving ledger proposals).
- ResearchAgent (thinkingLevel: "medium"): live web search, documentation lookup, scraping URLs. NEVER needsRag.
- BrainAgent (thinkingLevel: "high"): personal memories, historical facts, persona config or revisions. ALWAYS needsRag: true.
- StrategyAgent (thinkingLevel: "xhigh"): Sunday review, career prep, Mezudion strategy, system design, multi-domain advice. ALWAYS needsRag: true.

Rules:
- Stored targets, new habits, and reminders belong to OpsAgent. Ledger writes stay on FinanceAgent.
- Split independent domains into parallel tasks (e.g. set target + log habit + expense -> separate tasks).
- Set needsRag: false for transactional tasks, targets, expenses, habits, and pure web search.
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
