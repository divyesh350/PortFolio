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
import { resolveAssistantName } from "../default-persona";
import type { JarvisProposalRecord } from "../proposal-repository";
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
  /[₹$]|\b(rs|inr|rupees?|expense|spent|paid|loan|emi|budget|cost|price|void|reset|approve|approved|confirm|confirmed|execute|finance|financial|balance|ledger)\b/i;
const RESEARCH_VERB_RE =
  /\b(search|look\s*up|google|find\s+online|scrape|docs?|documentation|latest|news|browse|url|https?:|no\s+website|google\s+maps|places\s+near)\b/i;
const RESEARCH_FOLLOWUP_RE =
  /\b(give\s+me|show|where|list|names?|contacts?|details?|urls?|links?)\b/i;
const PRIOR_SEARCH_CONTEXT_RE =
  /\b(search|webSearch|listing|results?|caf[eé]|found|scrape|web\s+search)\b/i;
const BRAIN_OR_STRATEGY_RE =
  /\b(strategy|review|career|interview|remember|memory|persona|brain|goal|roadmap|system\s+design|why|history|compare|advice|what\s+did\s+we)\b/i;
const SINGLE_OPS_ACTION_RE =
  /^(?:please\s+)?(?:log|mark|complete|finish|done|check|add|create|update|rename|reprioritize|reschedule|edit|change|move|sync|draft|remind|set|start|track|schedule|block|cancel|delete|remove)\b/i;
const HABIT_SUFFIX_RE = /\b(?:done|completed|logged)\b$/i;
const VOICE_TOOL_INTENT_RE =
  /\b(tasks?|todos?|habb?its?|projects?|goals?|remind(?:ers?)?|schedules?|calendar|events?|meetings?|emails?|gmail|inbox|drafts?|complete|completed|log|logged|add|added|update|updated|rename|reprioritize|reschedule|status|summary)\b/i;
const SHORT_CONFIRMATION_RE =
  /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|please|go\s+ahead|do\s+it|add\s+it|create\s+it|save\s+it|set\s+it|schedule\s+it)(?:[\s,]+(?:please|go\s+ahead|do\s+it|jarvis))?)[.!\s]*$/i;
const RECENT_OFFER_TOPIC_RE =
  /\b(tasks?|todos?|schedules?|windows?|habb?its?|reminders?|targets?|goals?|workout|gym|study)\b/i;
const OFFER_CUE_RE =
  /\?|\b(?:would\s+you\s+like|want\s+me\s+to|shall\s+i|should\s+i|can\s+i|do\s+you\s+want|if\s+you(?:'d|\s+would)?\s+like|say\s+yes|confirm|go\s+ahead|ready\s+to)\b/i;
const STRATEGY_OR_MEMORY_TARGET_EXCLUSION_RE =
  /\b(strategy|career|interview|roadmap|system\s+design|remember|memory|what\s+did\s+we|history|advice)\b/i;
const TARGET_SLOT_RE =
  /\b(?:income\s+(?:target|goal)|monthly\s+income|loan\s+principal|monthly\s+loan\s+target|loan\s+(?:target|goal)|family\s+support|relocation)\b|\b(?:set|change|update|save)\b[\s\S]{0,30}\b(?:my\s+|the\s+)?(?:targets?|goals?|income)\b|\b(?:what(?:'s|\s+is)|show|check|tell\s+me)\b[\s\S]{0,30}\b(?:my\s+|the\s+)?(?:income\s+target|monthly\s+income|loan\s+principal|monthly\s+loan\s+target|loan\s+target|family\s+support|relocation|target)\b/i;
const TASK_COMPLETION_RE =
  /\b(?:mark|complete|finish|finished|done\s+with|checked\s+off)\b[\s\S]{1,60}\b(?:done|completed?|finished|task|todo)\b|^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:complete|finish|mark\s+done)\s+(?!my\s+day\b)\S+/i;
const REMINDER_COMMAND_OR_QUERY_RE = /\b(?:reminders?|remind\s+me)\b/i;
const JOB_APPLICATION_RE =
  /\b(?:job\s+applications?|job\s+pipeline|applied\s+(?:to|at|for)\s+\S+|apply\s+(?:to|for|on)\b)\b/i;
const SCHEDULE_COMMAND_RE =
  /\b(?:schedule|block(?:\s+out)?)\b[\s\S]{1,60}\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|weekdays?|daily|every\s+day|\d{1,2}(?::\d{2})?\s*(?:am|pm)|ist|schedule|window|block)\b/i;
const CONTEXTUAL_TARGET_UPDATE_RE =
  /\b(?:change|update|set|make|bump|raise|lower)\s+(?:it|that|this)\s+to\b/i;
const APPROVAL_ACTION_RE = /\b(approve|approved|confirm|confirmed|execute)\b/i;
const APPROVAL_NEGATION_RE =
  /\b(?:no|nope|nah|not|don'?t|do\s+not|skip|reject|cancel)\b/i;
const FINANCE_PROPOSAL_KINDS = new Set([
  "log_expense",
  "log_loan_payment",
  "void_finance_entry",
  "reset_loan_payments",
]);
const OPS_PROPOSAL_KINDS = new Set([
  "create_task",
  "log_habit",
  "create_reminder",
  "update_goal",
]);

function stripNumericCommas(text: string): string {
  return text.replace(/(\d),(?=\d)/g, "$1");
}

function stripConversationalCommaFillers(text: string): string {
  return text
    .replace(
      /^(?:(?:hi|hello|hey|ok|okay|alright|sure|well|so|yes|yeah|yep|no|now|jarvis|please)(?:\s+jarvis)?\s*,\s*)+/i,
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
function buildAssistantSpeakerRegex(assistantName?: string | null): RegExp {
  const cleanName = assistantName?.trim();
  if (!cleanName || cleanName.toLowerCase() === "jarvis") {
    return /^(?:jarvis|assistant):\s*/i;
  }
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^(?:jarvis|assistant|${escaped}):\\s*`, "i");
}

export function hasLatestAssistantOffer(
  recentSummary: string,
  assistantName?: string | null,
): boolean {
  const speakerRe = buildAssistantSpeakerRegex(assistantName);
  const lines = recentSummary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!speakerRe.test(line)) continue;
    return RECENT_OFFER_TOPIC_RE.test(line) && OFFER_CUE_RE.test(line);
  }
  return false;
}

function extractOfferQuote(
  recentSummary: string,
  assistantName?: string | null,
): string {
  const speakerRe = buildAssistantSpeakerRegex(assistantName);
  const lines = recentSummary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!speakerRe.test(line)) continue;
    if (!RECENT_OFFER_TOPIC_RE.test(line) || !OFFER_CUE_RE.test(line)) continue;
    const stripped = line.replace(speakerRe, "").trim();
    return stripped.length > 320 ? `${stripped.slice(0, 317)}...` : stripped;
  }
  return "";
}

function isContextualTargetUpdate(
  clean: string,
  recentSummary: string,
): boolean {
  if (!CONTEXTUAL_TARGET_UPDATE_RE.test(clean)) return false;
  if (
    /\b(?:expense|spent|loan\s+payment|paid\s+₹|food|lunch|dinner)\b/i.test(
      recentSummary,
    ) &&
    !/\b(?:target|goal|income|principal|relocation|family\s+support)\b/i.test(
      recentSummary,
    )
  ) {
    return false;
  }
  return true;
}

function isOpsWriteCommand(
  clean: string,
  definedHabitNames: string[],
): boolean {
  if (REMINDER_COMMAND_OR_QUERY_RE.test(clean)) {
    return true;
  }

  if (JOB_APPLICATION_RE.test(clean)) {
    return true;
  }

  if (
    TASK_COMPLETION_RE.test(clean) &&
    !/\b(?:loan|expense|payment|finance)\b/i.test(clean)
  ) {
    return true;
  }

  if (SCHEDULE_COMMAND_RE.test(clean)) {
    return true;
  }

  const lower = clean.toLowerCase();
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const hasOpsNoun =
    /\b(tasks?|todos?|habb?its?|projects?|goals?|reminders?|remind|gym|workout|schedules?|windows?|routines?|time\s*blocks?|calendar|events?|meetings?|emails?|gmail|drafts?)\b/i.test(
      clean,
    ) || matchesHabitName;
  const hasWriteVerb =
    SINGLE_OPS_ACTION_RE.test(clean) ||
    /\bremind\s+me\s+to\b/i.test(clean) ||
    /\b(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:create|add|make|update|rename|reprioritize|reschedule|edit|change|move|sync|draft|schedule|block|set|start|track|log|mark|complete|finish|cancel|delete|remove)\b/i.test(
      clean,
    );

  if (!hasWriteVerb || !hasOpsNoun) {
    return false;
  }

  return true;
}

function resolvePendingProposalApprovalRoute(
  clean: string,
  pendingProposals: JarvisProposalRecord[],
  opsTaskId: string,
): { entry: RouteEntryMode; tasks: PlannedTask[] } | null {
  if (APPROVAL_NEGATION_RE.test(clean)) {
    return null;
  }

  const isExplicitApproval = APPROVAL_ACTION_RE.test(clean);
  const isShortAffirm =
    pendingProposals.length > 0 && SHORT_CONFIRMATION_RE.test(clean);
  if (!isExplicitApproval && !isShortAffirm) {
    return null;
  }

  const mentionsFinance =
    /\b(expense|spent|loan|emi|payment|void|reset|finance|ledger|rupees?|₹)\b/i.test(
      clean,
    );
  const mentionsOps =
    /\b(goal|target|income|principal|relocation|family\s+support|schedule|window|habit|task|reminder)\b/i.test(
      clean,
    );

  if (pendingProposals.length === 0) {
    if (mentionsOps && !mentionsFinance) {
      return {
        entry: "pre_router_ops",
        tasks: [
          {
            id: opsTaskId,
            agent: "OpsAgent",
            label: defaultLabelForTask("OpsAgent", clean),
            instruction: clean,
            thinkingLevel: "low",
            needsRag: false,
          },
        ],
      };
    }
    if (mentionsFinance && !mentionsOps) {
      return {
        entry: "planner",
        tasks: [
          {
            id: "task_finance_1",
            agent: "FinanceAgent",
            label: defaultLabelForTask("FinanceAgent", clean),
            instruction: clean,
            thinkingLevel: "high",
            needsRag: false,
          },
        ],
      };
    }
    return null;
  }

  const lower = clean.toLowerCase();
  const matched = pendingProposals.filter((p) => {
    if (lower.includes(p.id.toLowerCase())) return true;
    const words = p.summary
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    return words.some((w) => lower.includes(w));
  });
  const candidates = matched.length > 0 ? matched : pendingProposals;

  const hasOps = candidates.some((p) => OPS_PROPOSAL_KINDS.has(p.kind));
  const hasFinance = candidates.some((p) => FINANCE_PROPOSAL_KINDS.has(p.kind));

  if (hasOps && !hasFinance && !mentionsFinance) {
    const targetList = candidates
      .filter((p) => OPS_PROPOSAL_KINDS.has(p.kind))
      .map((p) => `[${p.id}] ${p.summary}`)
      .join("; ");
    return {
      entry: "pre_router_ops",
      tasks: [
        {
          id: opsTaskId,
          agent: "OpsAgent",
          label: "Ops: Approve proposal",
          instruction: `User requested approval: "${clean}". Matching pending ops proposal(s): ${targetList}. Call executeProposal with the matching proposalId if unambiguous.`,
          thinkingLevel: "low",
          needsRag: false,
        },
      ],
    };
  }

  if (hasFinance && !hasOps && !mentionsOps) {
    const targetList = candidates
      .filter((p) => FINANCE_PROPOSAL_KINDS.has(p.kind))
      .map((p) => `[${p.id}] ${p.summary}`)
      .join("; ");
    return {
      entry: "planner",
      tasks: [
        {
          id: "task_finance_1",
          agent: "FinanceAgent",
          label: "Finance: Approve proposal",
          instruction: `User requested approval: "${clean}". Matching pending finance proposal(s): ${targetList}. Call executeProposal with the matching proposalId if unambiguous.`,
          thinkingLevel: "high",
          needsRag: false,
        },
      ],
    };
  }

  return null;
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
  pendingProposals: JarvisProposalRecord[] = [],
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
        isContextualTargetUpdate(clean, recentSummary) ||
        isOpsWriteCommand(clean, definedHabitNames) ||
        VOICE_TOOL_INTENT_RE.test(clean) ||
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

  const proposalApprovalRoute = resolvePendingProposalApprovalRoute(
    clean,
    pendingProposals,
    taskId,
  );
  if (
    proposalApprovalRoute &&
    (APPROVAL_ACTION_RE.test(clean) || !hasLatestAssistantOffer(recentSummary))
  ) {
    return proposalApprovalRoute;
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
    const instruction = `The user confirmed "${clean}" in response to your previous offer: "${quotedOffer}". Execute that action now with the matching tool (saveLifeGoal, addHabitDefinition, createReminder, createTask, completeTask, logHabit, or setScheduleWindow) instead of asking again.`;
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

  // Daily plan & schedule questions ("what is the plan for a day", "plan for today")
  if (
    !BRAIN_OR_STRATEGY_RE.test(clean) &&
    !MONEY_OR_PROPOSAL_RE.test(clean) &&
    /\b(?:plan\s+(?:for\s+)?(?:a|the|to)?\s*day|plan\s+my\s+day|today'?s?\s+plan|daily\s+plan)\b/i.test(
      clean,
    )
  ) {
    const hasWriteIntent =
      EXPLICIT_WRITE_OR_MUTATION_RE.test(clean) ||
      isOpsWriteCommand(clean, definedHabitNames);
    return {
      entry: "pre_router_ops",
      tasks: [
        {
          id: taskId,
          agent: "OpsAgent",
          label: "Daily plan overview",
          instruction: `${clean}\nSynthesize a grounded plan for today using [AUTHORITATIVE LIVE STATE], listCalendarEvents, and active habits/tasks.`,
          thinkingLevel: "low",
          needsRag: false,
          ...(hasWriteIntent ? {} : { readOnly: true }),
        },
      ],
    };
  }

  // Single-clause targets, assertions, habit writes, task writes, and reminder writes route directly to OpsAgent.
  const lower = clean.toLowerCase();
  const isAssertionStatement = DECLARATIVE_ASSERTION_RE.test(clean);
  const matchesHabitName = definedHabitNames.some((h) =>
    lower.includes(h.toLowerCase()),
  );
  const isShortDefinedHabitPing =
    matchesHabitName && (wordCount <= 5 || HABIT_SUFFIX_RE.test(clean));

  if (
    isAssertionStatement ||
    matchesTargetSlot(clean) ||
    isContextualTargetUpdate(clean, recentSummary) ||
    isOpsWriteCommand(clean, definedHabitNames) ||
    isShortDefinedHabitPing
  ) {
    if (
      channel === "voice" ||
      wordCount <= 20 ||
      JOB_APPLICATION_RE.test(clean)
    ) {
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
      (BRAIN_OR_STRATEGY_RE.test(clean) && !VOICE_TOOL_INTENT_RE.test(clean))
    ) {
      return null;
    }

    if (
      BRAIN_OR_STRATEGY_RE.test(clean) &&
      /\b(strategy|review|career|interview|remember|memory|persona|brain|roadmap|advice|what\s+did\s+we)\b/i.test(
        clean,
      )
    ) {
      return null;
    }

    if (VOICE_TOOL_INTENT_RE.test(clean)) {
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
    /\b(?:no\s+website|google\s+maps|places\s+near|cafes?|restaurants?|clinics?)\b/i.test(
      clean,
    ) &&
    !JOB_APPLICATION_RE.test(clean)
  ) {
    return {
      entry: "planner",
      tasks: [
        {
          id: "task_research_places",
          agent: "ResearchAgent",
          label: "Places search",
          instruction: `${clean}\nUse placesSearch. Label websites as "Website on Google" or "No website on Google".`,
          thinkingLevel: "medium",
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
    /\b(tasks?|todos?|habb?its?|reminders?|remind|gym|workout|job\s+applications?|schedules?)\b/i.test(
      clean,
    )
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
  maxParallelAgents = 2,
): PlannedTask[] {
  const cap = Math.max(1, Math.min(2, maxParallelAgents));
  const rawClauses = userInput
    .split(/\s*(?:(?<!\d),(?!\d)|;|\band\b|\bthen\b)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const clauses = rawClauses.length > 0 ? rawClauses : [userInput.trim()];

  const tasks: PlannedTask[] = clauses.slice(0, cap).map((clause, idx) => {
    let agent: SpecialistAgentName = "OpsAgent";
    if (
      matchesTargetSlot(clause) ||
      isOpsWriteCommand(clause, []) ||
      TASK_COMPLETION_RE.test(clause) ||
      REMINDER_COMMAND_OR_QUERY_RE.test(clause) ||
      JOB_APPLICATION_RE.test(clause) ||
      SCHEDULE_COMMAND_RE.test(clause)
    ) {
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
 * Routes follow-ups that ask for a prior web-search list back to ResearchAgent.
 */
export function tryResearchFollowUpRoute(
  userInput: string,
  recentSummary: string,
): { entry: RouteEntryMode; tasks: PlannedTask[] } | null {
  const clean = userInput.trim();
  if (!clean || !recentSummary.trim()) return null;
  if (!RESEARCH_FOLLOWUP_RE.test(clean)) return null;
  if (!PRIOR_SEARCH_CONTEXT_RE.test(recentSummary)) return null;
  return {
    entry: "planner",
    tasks: [
      {
        id: "task_research_followup_1",
        agent: "ResearchAgent",
        label: "Research: Continue list",
        instruction: `Continue the prior web research using conversation context. User follow-up: "${clean}". Return the full sourced list (names, contacts, URLs). Re-run webSearch if needed. Do not ask which items to include.`,
        thinkingLevel: "medium",
        needsRag: false,
      },
    ],
  };
}

export type TurnRouteClass =
  | "state-query"
  | "single-write"
  | "approval"
  | "assertion"
  | "chit-chat"
  | "multi-intent";

const DAILY_PLAN_QUERY_RE =
  /\b(?:plan\s+(?:for\s+)?(?:a|the|to)?\s*day|plan\s+my\s+day|today'?s?\s+plan|daily\s+plan)\b/i;

const DECLARATIVE_ASSERTION_RE =
  /^(?:actually[,!\s]+)?(?:my\s+)?(?:loan(?:\s+(?:principal|amount|remaining))?|monthly\s+(?:income|loan)(?:\s+target)?|income(?:\s+target)?|salary|emi|rent|pg(?:\s+rent)?)\s+(?:is|equals|=|actually\s+is)\s+(?:₹|rs\.?|inr)?\s*\d|^i\s+(?:already\s+)?(?:paid|earned|completed|logged|finished)\s+(?:₹|rs\.?|inr)?\s*\d/i;

export interface ClassifyTurnIntentOptions {
  channel?: JarvisChannel;
  recentSummary?: string;
  lastAssistantMessage?: string;
  pendingProposalsCount?: number;
  hasPendingQuestion?: boolean;
  hasPendingSlot?: boolean;
  definedHabitNames?: string[];
}

export interface FollowUpResolution {
  resolvedInput: string;
  usedCarryOver: boolean;
  followUpType?: "detail_request" | "affirmative_offer" | "entity_reference";
}

const EXTERNAL_TOOL_OR_WEB_RE =
  /\b(?:search\s+(?:web|online|google|for)|look\s+up|scrape|https?:\/\/|google\s+calendar|calendar\s+events?|unread\s+(?:emails?|gmails?|messages?)|inbox|emails?\s+from|gmail|no\s+website|google\s+maps|places\s+near|cafes?\s+near)\b/i;

const EXPLICIT_WRITE_OR_MUTATION_RE =
  /\b(?:add|create|new)\s+(?:a\s+|an\s+|the\s+|my\s+)?(?:tasks?|todos?|habb?its?|reminders?|goals?|projects?|events?|meetings?|drafts?|notes?|memories?|facts?)\b|\bremind\s+me\b|\b(?:complete|finish|mark|check\s+off|toggle|close|reopen|delete|remove|cancel|archive|void|reset|draft|compose|reply|send|schedule|reschedule|move|rename|update|change|edit|modify)\s+(?:the\s+|this\s+|that\s+|my\s+|a\s+)?(?:tasks?|todos?|habb?its?|reminders?|goals?|projects?|targets?|income|loan|events?|meetings?|drafts?|emails?|entries?|payments?|priority|status|due\s+date|it|that)\b|\bmark\s+(?:[a-z0-9\s]{1,40})\s+(?:as\s+)?(?:done|completed?|urgent|high|medium|low|in[\s_-]progress)\b|\b(?:set|update|change)\s+(?:my\s+|the\s+)?(?:income(?:\s+target)?|loan(?:\s+principal)?|monthly\s+(?:loan|income|target|family)|family\s+support|relocation)\b|\b(?:i\s+)?(?:spent|paid|logged|bought|earned|received)\s+(?:₹|rs\.?|inr)?\s*\d|\b(?:log|logged|record)\s+(?:expense|loan|payment|habb?it|gym|workout)\b/i;

const DETAIL_FOLLOWUP_RE =
  /\b(?:with\s+(?:complete|full)\s+details?|with\s+(?:the\s+)?(?:task|goal|habit|project)\s+names?|show\s+(?:the\s+)?names?|give\s+me\s+(?:all\s+)?details?|full\s+list|which\s+ones?)\b/i;

const PRONOUN_ENTITY_RE =
  /\b(?:mark\s+(?:it|that|this)|update\s+(?:it|that|its)|delete\s+(?:it|that)|remove\s+(?:it|that)|cancel\s+(?:it|that)|change\s+its|make\s+it|first\s+one|second\s+one)\b/i;

const STATE_READ_NOUN_RE =
  /\b(?:tasks?|todos?|to[\s_-]?do|backlog|habb?its?|streaks?|goals?|targets?|milestones?|loan|debt|finance|financial|expenses?|spending|income|cashflow|money|schedules?|windows?|services?|health|uptime|errors?|setup|what\s+(?:and\s+)?all\s+(?:we|i)\s+have|complete\s+details|with\s+the\s+task\s+name|overview|full\s+status|snapshot|summary)\b/i;

const STATE_READ_QUESTION_RE =
  /\b(?:what|which|how\s+many|list|show|tell\s+me|check|give\s+me|overview|summary|status|brief|progress|remaining|left|pending|open|today)\b/i;

const PURE_CHITCHAT_RE =
  /^(?:hi+|hello+|hey+|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you(?:\s+doing)?|what'?s\s+up|thanks?|thank\s+you|cool|nice|great|ok(?:ay)?|got\s+it|who\s+are\s+you|what\s+can\s+you\s+do|bye)[!.?,\s]*$/i;

const SHORT_APPROVAL_WORDS_RE =
  /^(?:(?:yes|yeah|yep|yup|ok(?:ay)?|sure)[,!\s]+)?(?:yes|yeah|yep|yup|ok(?:ay)?|sure|approve(?:\s+(?:it|that|this|all|first|second|\d+))?|confirm(?:\s+(?:it|that))?|go\s+ahead|do\s+it|reject|cancel|skip|no(?:\s+thanks)?)[!.?,\s]*$/i;

const STRATEGY_OR_MEMORY_RE =
  /\b(?:strategy|review|career|interview|system\s+design|roadmap|remember|memory|memories|persona|brain|advice|what\s+did\s+we)\b/i;

function extractLastJarvisLine(
  recentSummary: string,
  assistantName?: string | null,
): string {
  const speakerRe = buildAssistantSpeakerRegex(assistantName);
  const lines = recentSummary
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (speakerRe.test(line)) {
      return line.replace(speakerRe, "").trim();
    }
  }
  return "";
}

/**
 * Resolves ambiguous short follow-ups ("with complete details...", "yes", "mark it done")
 * by carrying over the previous assistant message / recent summary topic without
 * splitting conversational clauses across multiple agents.
 */
export function resolveFollowUpWithContext(
  userInput: string,
  recentSummary: string,
  lastAssistantMessage?: string,
): FollowUpResolution {
  const clean = userInput.trim();
  const prior =
    lastAssistantMessage?.trim() || extractLastJarvisLine(recentSummary);

  if (!clean || !prior) {
    return { resolvedInput: clean, usedCarryOver: false };
  }

  const wordCount = clean.split(/\s+/).filter(Boolean).length;

  if (DETAIL_FOLLOWUP_RE.test(clean)) {
    const mentionsTopic =
      /\b(tasks?|todos?|goals?|habb?its?|money|expenses?|loan|what\s+(?:and\s+)?all)\b/i.test(
        clean,
      );
    if (mentionsTopic) {
      return {
        resolvedInput: clean,
        usedCarryOver: true,
        followUpType: "detail_request",
      };
    }

    const priorTopics: string[] = [];
    if (/\btasks?\b/i.test(prior)) priorTopics.push("tasks");
    if (/\bhabb?its?\b/i.test(prior)) priorTopics.push("habits");
    if (/\bgoals?\b/i.test(prior)) priorTopics.push("goals");
    if (/\b(loan|expense|money|income)\b/i.test(prior))
      priorTopics.push("money");
    const suffix =
      priorTopics.length > 0 ? priorTopics.join(", ") : "tasks, habits, goals";
    return {
      resolvedInput: `${clean} for ${suffix}`,
      usedCarryOver: true,
      followUpType: "detail_request",
    };
  }

  if (
    wordCount <= 6 &&
    SHORT_APPROVAL_WORDS_RE.test(clean) &&
    (/\?$/.test(prior) ||
      /\b(?:would\s+you\s+like|shall\s+i|want\s+me\s+to|confirm|approve)\b/i.test(
        prior,
      ))
  ) {
    // Keep bare affirmative exact so preRouteTurn / isBareAffirmative match cleanly;
    // prior assistant offer is already supplied in recentSummary.
    return {
      resolvedInput: clean,
      usedCarryOver: true,
      followUpType: "affirmative_offer",
    };
  }

  if (wordCount <= 12 && PRONOUN_ENTITY_RE.test(clean)) {
    return {
      resolvedInput: `${clean}\n[Prior assistant context: ${prior.slice(0, 220)}]`,
      usedCarryOver: true,
      followUpType: "entity_reference",
    };
  }

  return { resolvedInput: clean, usedCarryOver: false };
}

/**
 * Deterministic 0-token turn intent classifier (`state-query | single-write | approval | chit-chat | multi-intent`)
 * preventing conversational read queries from fanning out into multi-agent writes.
 */
export function classifyTurnIntent(
  userInput: string,
  opts?: ClassifyTurnIntentOptions,
): TurnRouteClass {
  const clean = userInput.trim();
  if (!clean) return "chit-chat";

  const words = clean.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const hasPendingProposals = (opts?.pendingProposalsCount ?? 0) > 0;
  const hasInteractivePrompt = Boolean(
    opts?.hasPendingQuestion || opts?.hasPendingSlot,
  );

  // 1. Approval / disambiguation selection
  if (
    (hasPendingProposals && SHORT_APPROVAL_WORDS_RE.test(clean)) ||
    /\b(?:approve|reject|confirm)\s+(?:(?:the|this|that|my)\s+)?(?:(?:expense|loan|goal|budget|schedule|habit|task|browser)\s+)?(?:proposal|pending|change|expense|payment)\b/i.test(
      clean,
    ) ||
    (hasInteractivePrompt &&
      wordCount <= 6 &&
      SHORT_APPROVAL_WORDS_RE.test(clean))
  ) {
    return "approval";
  }

  // 2. External read / web research / calendar / Gmail / daily-plan cannot be answered by SQL-only StateQueryService
  const hasExternalWebOrOAuth =
    EXTERNAL_TOOL_OR_WEB_RE.test(clean) || DAILY_PLAN_QUERY_RE.test(clean);

  // 2b. Declarative assertion ("My loan principal is 66000", "I already paid 10k")
  if (
    !hasExternalWebOrOAuth &&
    !STRATEGY_OR_MEMORY_RE.test(clean) &&
    DECLARATIVE_ASSERTION_RE.test(clean)
  ) {
    return "assertion";
  }

  // 3. Explicit write / mutation intent check
  const hasExplicitWrite = EXPLICIT_WRITE_OR_MUTATION_RE.test(clean);
  const definedHabits = opts?.definedHabitNames ?? [];
  const lower = clean.toLowerCase();
  const hasHabitLogCommand =
    definedHabits.some(
      (h) => h.trim().length > 0 && lower.includes(h.trim().toLowerCase()),
    ) &&
    /\b(?:did|done|completed?|logged?|finished?|skip(?:ped)?)\b/i.test(clean);

  const anyWrite = hasExplicitWrite || hasHabitLogCommand;

  // 4. Multi-intent: check if >= 2 genuinely independent action/domain clauses exist
  if (!STATE_READ_NOUN_RE.test(clean) || anyWrite || hasExternalWebOrOAuth) {
    const withoutReadModifiers = clean
      .replace(DETAIL_FOLLOWUP_RE, "")
      .replace(/\bwhat\s+and\s+all\b/gi, "what")
      .trim();
    const candidateClauses = withoutReadModifiers
      .split(/\s*(?:(?<!\d),(?!\d)|;|\band\b|\bthen\b)\s*/i)
      .map((c) => c.trim())
      .filter((c) => c.length >= 3);

    let actionClauseCount = 0;
    for (const clause of candidateClauses) {
      if (
        EXPLICIT_WRITE_OR_MUTATION_RE.test(clause) ||
        EXTERNAL_TOOL_OR_WEB_RE.test(clause) ||
        MONEY_OR_PROPOSAL_RE.test(clause) ||
        STRATEGY_OR_MEMORY_RE.test(clause)
      ) {
        actionClauseCount++;
      }
    }
    if (actionClauseCount >= 2) {
      return "multi-intent";
    }
  }

  // 5. Pure deterministic SQL read-only state query
  if (
    !anyWrite &&
    !hasExternalWebOrOAuth &&
    !STRATEGY_OR_MEMORY_RE.test(clean) &&
    (STATE_READ_NOUN_RE.test(clean) || DETAIL_FOLLOWUP_RE.test(clean)) &&
    (STATE_READ_QUESTION_RE.test(clean) ||
      DETAIL_FOLLOWUP_RE.test(clean) ||
      wordCount <= 12)
  ) {
    return "state-query";
  }

  // 6. Pure chit-chat
  if (
    !anyWrite &&
    !hasExternalWebOrOAuth &&
    !STRATEGY_OR_MEMORY_RE.test(clean) &&
    !STATE_READ_NOUN_RE.test(clean) &&
    (PURE_CHITCHAT_RE.test(clean) || (wordCount <= 7 && !/\d/.test(clean)))
  ) {
    return "chit-chat";
  }

  return "single-write";
}

/**
 * Plans specialist subtasks using Groq structured output (Gemini 4 low fallback,
 * then deterministic local clause splitter), capped at 2 parallel agents in production.
 */
export async function planTurnTasks(
  userInput: string,
  recentSummary: string,
  ctx: JarvisGraphRuntimeContext,
): Promise<{ entry: RouteEntryMode; tasks: PlannedTask[] }> {
  const followUp = resolveFollowUpWithContext(userInput, recentSummary);
  const resolvedInput = followUp.resolvedInput;

  const pre = preRouteTurn(
    resolvedInput,
    "web",
    ctx.definedHabitNames,
    recentSummary,
    ctx.pendingProposals,
  );
  if (pre) {
    return pre;
  }

  const routeClass = classifyTurnIntent(resolvedInput, {
    channel: "web",
    recentSummary,
    pendingProposalsCount: ctx.pendingProposals?.length ?? 0,
    definedHabitNames: ctx.definedHabitNames,
  });

  if (routeClass === "state-query" && !ctx.plannerFn) {
    return {
      entry: "state_query",
      tasks: [
        {
          id: "task_state_1",
          agent: "OpsAgent",
          label: "State query",
          instruction: resolvedInput,
          thinkingLevel: "low",
          needsRag: false,
          readOnly: true,
        },
      ],
    };
  }

  if (routeClass === "chit-chat" && !ctx.plannerFn) {
    return {
      entry: "pre_router_voice",
      tasks: [
        {
          id: "task_voice_1",
          agent: "VoiceAgent",
          label: "Chat reply",
          instruction: resolvedInput,
          thinkingLevel: "low",
          needsRag: false,
          readOnly: true,
        },
      ],
    };
  }

  const researchFollowUp = tryResearchFollowUpRoute(
    resolvedInput,
    recentSummary,
  );
  if (researchFollowUp) {
    return researchFollowUp;
  }

  const maxParallel = ctx.plannerFn
    ? Math.max(1, Math.min(4, ctx.maxParallelAgents || 4))
    : Math.max(1, Math.min(2, ctx.maxParallelAgents || 2));

  if (ctx.plannerFn) {
    const custom = await ctx.plannerFn({
      userInput: resolvedInput,
      recentSummary,
      maxParallelAgents: maxParallel,
      pendingProposals: ctx.pendingProposals,
    });
    return {
      entry: "planner",
      tasks: normalizePlannedTasks(custom, maxParallel),
    };
  }

  const pendingProposals = ctx.pendingProposals ?? [];
  const pendingBlock =
    pendingProposals.length > 0
      ? `\nActive Pending Proposals:\n${pendingProposals.map((p) => `- [${p.id}] (${p.kind}) ${p.summary}`).join("\n")}`
      : "";

  const assistantName = resolveAssistantName(ctx.hotContext);
  const systemPrompt = `You are the ${assistantName} task planner. Decompose the user's message into 1 to ${maxParallel} independent specialist subtasks.
Available specialists:
- OpsAgent (thinkingLevel: "low"): stored targets and goals (income target, monthly income, loan principal, monthly loan target, family support, relocation), creating or logging habits (configured: ${ctx.definedHabitNames.join(", ") || "none"}), tasks (create/complete/list), reminders (create/list/cancel), schedule windows, job applications, and approving ops proposals (update_goal, create_task, log_habit, create_reminder).
- FinanceAgent (thinkingLevel: "high"): ledger writes and queries (expenses, loan payments, finance summary, voiding, resetting, approving ledger proposals).
- ResearchAgent (thinkingLevel: "medium"): live web search, Google Places lookups, documentation lookup, scraping URLs. NEVER needsRag.
- BrainAgent (thinkingLevel: "high"): personal memories, historical facts, persona config or revisions. ALWAYS needsRag: true.
- StrategyAgent (thinkingLevel: "xhigh"): Sunday review, career prep, Mezudion strategy, system design, multi-domain advice. ALWAYS needsRag: true.

Rules:
- Return 1 task unless the user genuinely requested 2 independent actions in different domains (hard max ${maxParallel}). Never split a single question or conversational follow-up into multiple subtasks.
- Stored targets, new habits, tasks, reminders, schedules, job applications, and ops proposal approvals belong to OpsAgent. Ledger writes and finance proposal approvals stay on FinanceAgent.
- Set needsRag: false for transactional tasks, targets, expenses, habits, and pure web search.
- Set needsRag: true ONLY when historical memory or personal background is needed.${pendingBlock}`;

  try {
    const createModel = ctx.createModelFn ?? createRoutedChatModel;
    const { model } = await createModel("planner", {
      agentName: "planner",
      structuredSchema: plannerOutputSchema,
      resolvedKeys: ctx.resolvedKeys,
      cooldownMap: ctx.hotContext?.cooldownMap,
      quotaMap: ctx.hotContext?.quotaMap,
      temperature: 0,
    });

    const parsed = (await model.invoke([
      new SystemMessage(systemPrompt),
      new HumanMessage(
        recentSummary
          ? `Recent summary:\n${recentSummary}\n\nUser input: ${resolvedInput}`
          : resolvedInput,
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
    tasks: splitAndPlanLocally(resolvedInput, maxParallel),
  };
}
