/**
 * @file chat-service.ts
 * @description Orchestrates the JARVIS chat pipeline: injects active persona,
 *              live user profile (LifeGoal, HabitDefinition, ScheduleWindow),
 *              pending proposals, top-5 semantic memories, and last 10 messages;
 *              persists structured askUser choice metadata for Center and Telegram buttons.
 *
 * @responsibilities
 * - Retrieve active persona system prompt and live profile state.
 * - Retrieve top 5 semantic memory chunks for user query.
 * - Assemble prompt with last 10 JarvisMessage history records.
 * - Save user and assistant messages sequentially with structured question metadata.
 * - Ensure empty profiles produce an askUser question before writing any goal.
 * - Execute inline fact extraction before returning.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/fact-extraction.ts: Inline memory extraction
 * - src/server/jarvis/memory-repository.ts: Cosine similarity retrieval
 * - src/server/jarvis/persona-repository.ts: Active persona accessor
 * - src/server/jarvis/profile-repository.ts: User profile snapshot
 * - src/server/jarvis/proposal-repository.ts: Pending proposal queue
 * - src/server/jarvis/finance-repository.ts: Financial summary
 * - src/server/jarvis/tool-orchestrator.ts: Bounded tool loop
 *
 * @usedBy
 * - src/server/actions/jarvis.actions.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 * - src/server/jarvis/telegram-webhook.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import {
  formatAssistantIdentityPromptBlock,
  formatUserSalutationPromptBlock,
  interpolateAssistantName,
  resolveAssistantName,
  resolveUserSalutation,
} from "./default-persona";
import { extractAndSaveFactsInline } from "./fact-extraction";
import {
  formatOutboundMessage,
  sanitizeActionChips,
  stripInternalIds,
  type ActionChip,
} from "./formatters/outbound-formatter";
import {
  getFinanceSummary,
  type FinanceSummaryData,
} from "./finance-repository";
import {
  runJarvisGraph,
  type RunJarvisGraphInput,
  type RunJarvisGraphOutput,
} from "./graph/workflow";
import type {
  GraphStreamHooks,
  JarvisChannel,
  RouteTrace,
} from "./graph/state";
import {
  compactProfileToLoanTotals,
  loadJarvisTurnHotContext,
  type HotCacheRedisClient,
  type HotJarvisTurnContext,
} from "./hot-cache";
import {
  clearPendingActionSlot,
  getPendingActionSlot,
  matchPendingSlotCandidate,
} from "./life-os/entity-resolver";
import { searchSimilarMemory } from "./memory-repository";
import { formatINR } from "./money";
import { getActivePersona } from "./persona-repository";
import { loadTurnState, saveTurnState } from "./turn-state-service";
import {
  getUserProfileSnapshot,
  type UserProfileSnapshot,
} from "./profile-repository";
import {
  approveProposal,
  listPendingProposals,
  mapProposalToDomains,
  type JarvisProposalRecord,
  type MutatedDomain,
  type ProposalPrismaClient,
} from "./proposal-repository";
import {
  dispatchTool,
  executeToolLoop,
  type ExecutedToolRecord,
  type PendingQuestionPrompt,
  type ToolExecutionContext,
  type ToolLoopStreamHooks,
} from "./tool-orchestrator";
import type { LlmMessage, LlmProviderName, MemoryChunk } from "./types";
import {
  getJarvisSettings,
  type OrchestrationMode,
} from "./voice-settings-repository";

export interface ChatQuestionMetadata {
  text: string;
  options: string[];
  topic?: string;
  answeredAt?: string;
}

export interface ChatMessageMetadata {
  question?: ChatQuestionMetadata;
  route?: RouteTrace;
  executionTrace?: import("./graph/state").ExecutionTracePayload;
  actionChips?: ActionChip[];
  places?: import("./places/places-service").PlacesSearchPayload;
}

export interface ChatMessageRecord {
  id: string;
  role: string;
  content: string;
  metadata?: ChatMessageMetadata | null;
  createdAt: Date;
}

export interface ChatCompletionResponse {
  reply: string;
  assistantMessageId: string;
  provider: string;
  model: string;
  latencyMs: number;
  extractedFacts: string[];
  retrievedMemories: MemoryChunk[];
  executedTools?: ExecutedToolRecord[];
  createdProposals?: JarvisProposalRecord[];
  pendingProposals?: JarvisProposalRecord[];
  actionChips?: ActionChip[];
  places?: import("./places/places-service").PlacesSearchPayload;
  pendingQuestion?: (PendingQuestionPrompt & { messageId: string }) | null;
  mutatedDomains?: MutatedDomain[];
  financeSummary?: FinanceSummaryData;
  routeTrace?: RouteTrace | null;
  /** Present only when `deferPersistence: true`; persists user + assistant rows in `after()`. */
  persistTurnFn?: (extraRouteMeta?: Record<string, unknown>) => Promise<void>;
}

export interface ChatServicePrismaClient extends ProposalPrismaClient {
  jarvisMessage: {
    findFirst(args?: unknown): Promise<{
      id: string;
      role: string;
      content: string;
      metadata?: unknown;
      createdAt: Date;
    } | null>;
    findMany(args?: unknown): Promise<
      Array<{
        id: string;
        role: string;
        content: string;
        metadata?: unknown;
        createdAt: Date;
      }>
    >;
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      role: string;
      content: string;
      metadata?: unknown;
      createdAt: Date;
    } | null>;
    create(args: { data: unknown }): Promise<{
      id: string;
      role: string;
      content: string;
      metadata?: unknown;
      createdAt: Date;
    }>;
    update(args: { where: { id: string }; data: unknown }): Promise<unknown>;
  };
}

const BARE_AFFIRMATIVE_RE = /^(yes|approve|approved|confirm)[.!]*$/i;
const EXPLICIT_APPROVE_WORD_RE =
  /^(?:(?:yes|yeah|yep|ok|okay|please)[\s,]+)?(?:approve|approved|confirm|confirmed)(?:[\s,]+(?:it|that|this|the\s+proposal|this\s+proposal|please))?[.!\s]*$/i;
const PROPOSAL_NEGATION_OR_REJECT_RE =
  /\b(?:no|nope|nah|not|don'?t|do\s+not|never|skip|reject|cancel|stop|wait|abort|decline)\b/i;
const PROPOSAL_MULTI_INTENT_RE = /[;+&]|\b(?:and|also|then|but)\b/i;
const PROPOSAL_APPROVAL_AFFIRMATIVE_RE =
  /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|please|go\s+ahead|do\s+it|approve|approved|confirm|confirmed)(?:[\s,]+(?:please|go\s+ahead|do\s+it|approve|approved|confirm|confirmed|it|that|this|the\s+proposal|this\s+proposal|jarvis)){0,3})[.!\s]*$/i;

const PENDING_QUEUE_CONTEXT_RE =
  /\b(awaiting|pending|queued for|for your|needs?|requires?|before)\s+approval\b|\bno\s+(pending\s+)?proposals?\b|\bnot\s+(yet\s+)?(approved|applied|executed|written|voided|reset)\b|\bnothing\s+(was\s+)?(written|approved|voided|reset|changed)\b/gi;

const APPROVAL_CLAIM_RE =
  /✅\s*(approved|done|confirmed|executed|voided|reset)|\b(i(?:'ve| have)|we(?:'ve| have))?\s*(approved|confirmed|executed)\s+(the\s+)?(proposal|request|payment|expense|reset|void|entry|entries|change)|\b(i(?:'ve| have)\s+)?(reset|voided)\s+(all\s+)?(your\s+)?(recorded\s+)?(loan\s+payments?|finance\s+entr(?:y|ies)|ledger)\b|\b(proposal|payment|expense|loan\s+payments?|entries?|ledger)\s+(has\s+been|have\s+been|was|were|is)\s+(approved|confirmed|executed|voided|reset)\b|^\s*(✅\s*)?(approved|confirmed)[.!:\s]/im;

const TASK_CREATE_CLAIM_RE =
  /\b(i(?:'ve| have)\s+)?added\s+(?:a\s+|the\s+|your\s+)?task\b|\b(i(?:'ve| have)\s+)?created\s+(?:a\s+|the\s+|your\s+)?task\b|\b(it'?s|it is)\s+now\s+on\s+your\s+task\s+list\b|\b(?:task|added).+\s+on\s+your\s+task\s+list\b|\btask\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:created|added|saved)\b/i;

const HABIT_CREATE_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:created|added|saved|set\s+up|started)\s+(?:a\s+|the\s+|your\s+|new\s+){0,2}(?:daily\s+)?habb?its?\b|\b(?:new\s+)?habb?it\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:created|added|saved|set\s+up|enabled)\b|\badded\b[^.!?\n]{0,40}\bto\s+your\s+habb?its?\b/i;

const REMINDER_CREATE_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:created|added|saved|set(?:\s+up)?|scheduled)\s+(?:a\s+|the\s+|your\s+|new\s+)?reminders?\b|\breminders?\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was|is)\s+(?:created|added|saved|set(?:\s+up)?|scheduled)\b|\b(?:i(?:'ll| will)|i(?:'ve| have))\s+remind\s+you\b/i;

const GOAL_SAVE_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:set|saved|updated|changed|recorded|created|configured)\s+(?:your\s+|the\s+|new\s+)?(?:monthly\s+)?(?:income|loan\s+principal|monthly\s+loan|family\s+support|relocation)?\s*(?:targets?|goals?|principal)\b|\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:set|saved|updated|changed|recorded)\s+(?:your\s+|the\s+)?(?:monthly\s+income|income\s+target|loan\s+principal|family\s+support|relocation)\b|\b(?:your|the)\s+(?:monthly\s+)?(?:income|loan\s+principal|monthly\s+loan|family\s+support|relocation)?\s*(?:targets?|goals?|principal)\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:set|saved|updated|changed|recorded|created)\b/i;

const GENERIC_CREATE_CLAIM_RE =
  /^(?:ok(?:ay)?|sure|got\s+it|done|alright)[,!\s]+(?:i(?:'ve| have)\s+)?(?:created|saved|added|updated|logged|marked|completed|scheduled|deleted|drafted)(?:\s+(?:it|that))?[.!]*$/i;

const TASK_MUTATION_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:updated|renamed|reprioritized|rescheduled|completed|finished|marked|checked\s+off|toggled)\b[^.!?\n]{0,60}\b(?:tasks?|todos?|subtasks?|priority|due\s+date|status)\b|\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:completed|finished|marked)\b[^.!?\n]{0,50}\b(?:as\s+)?(?:done|completed?|finished|in[\s_-]progress|urgent|high|medium|low)\b|\b(?:tasks?|subtasks?)\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was|were)\s+(?:updated|renamed|reprioritized|rescheduled|completed|finished|marked|checked\s+off|toggled)\b/i;

const HABIT_MUTATION_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:logged|marked|updated|renamed|checked\s+off|recorded)\b[^.!?\n]{0,50}\b(?:habb?its?|streak|cadence|gym|workout)\b|\b(?:habb?its?)\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:logged|marked|updated|renamed|recorded)\b|\b(?:i(?:'ve| have)\s+)?logged\s+(?!₹|\d|expense|loan)[a-z][a-z0-9\s]{1,30}(?:for\s+today|habit)?[.!]?$/i;

const PROJECT_MUTATION_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:created|added|updated|renamed|paused|completed|archived)\b[^.!?\n]{0,50}\b(?:workspace\s+)?projects?\b|\b(?:workspace\s+)?projects?\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:created|added|updated|renamed|paused|completed|archived)\b/i;

const CALENDAR_MUTATION_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:scheduled|created|added|updated|rescheduled|moved|deleted|removed|synced)\b[^.!?\n]{0,55}\b(?:calendar\s+events?|calendar|meetings?|appointments?|events?|schedule\s+blocks?)\b|\b(?:calendar\s+events?|meetings?|events?)\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:scheduled|created|added|updated|rescheduled|moved|deleted|removed|synced)\b/i;

const GMAIL_DRAFT_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:drafted|created|saved|composed|prepared)\b[^.!?\n]{0,50}\b(?:gmail\s+)?(?:drafts?|emails?|messages?|repl(?:y|ies))\b|\b(?:gmail\s+drafts?|drafts?|emails?)\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:created|saved|drafted|prepared)\b/i;

const REMINDER_MUTATION_CLAIM_RE =
  /\b(?:i(?:'ve| have)\s+|we(?:'ve| have)\s+)?(?:cancelled|canceled|deleted|removed|completed)\b[^.!?\n]{0,40}\breminders?\b|\breminders?\b[^.!?\n]{0,40}\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:cancelled|canceled|deleted|removed|completed)\b/i;

const CLAIM_NEGATION_OR_OFFER_RE =
  /\b(?:would\s+you\s+like|want\s+me\s+to|shall\s+i|should\s+i|can\s+i|do\s+you\s+want|did\s+not|didn't|was\s+not|wasn't|has\s+not|hasn't|have\s+not|haven't|could\s+not|couldn't|cannot|can't|not\s+(?:yet\s+)?(?:created|added|saved|set|scheduled|updated|completed|marked|logged|deleted|drafted|cancelled|canceled)|no\s+(?:task|habb?it|reminder|target|goal|project|event|draft)\s+(?:was|has))\b/i;

/**
 * Returns true if the message is a bare affirmative ("yes", "approve", "approved", "confirm").
 */
export function isBareAffirmative(text: string): boolean {
  return BARE_AFFIRMATIVE_RE.test(text.trim());
}

/**
 * Returns true when a spoken or typed reply is a clean generic approval affirmative
 * (e.g. "Yes, approve it.", "Approve that.", "Yeah.", "Sure, go ahead.", "Confirm it.", "Do it.")
 * while rejecting negations, multi-intent utterances, and specific proposal selectors.
 */
export function isProposalApprovalAffirmative(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (PROPOSAL_NEGATION_OR_REJECT_RE.test(trimmed)) return false;
  if (PROPOSAL_MULTI_INTENT_RE.test(trimmed)) return false;
  return PROPOSAL_APPROVAL_AFFIRMATIVE_RE.test(trimmed);
}

/**
 * Detects whether an LLM reply claims an approval, void, or loan reset succeeded.
 */
export function hasUnverifiedApprovalClaim(reply: string): boolean {
  const trimmed = reply.trim();
  if (!trimmed) return false;
  const stripped = trimmed.replace(PENDING_QUEUE_CONTEXT_RE, "");
  return APPROVAL_CLAIM_RE.test(stripped);
}

/**
 * Replaces unverified approval claims when no proposal transaction committed during the turn.
 */
export function guardUnverifiedApprovalReply(
  reply: string,
  hasVerifiedApproval: boolean,
): string {
  if (hasVerifiedApproval) return reply;
  if (!hasUnverifiedApprovalClaim(reply)) return reply;
  return 'No proposal was approved or executed in the database. Use the Approval Queue (or reply "yes" when exactly one proposal is pending) to commit changes.';
}

function hasToolSuccessOrProposal(
  executedTools: ExecutedToolRecord[],
  toolNames: readonly string[],
): boolean {
  return executedTools.some((t) => {
    if (!toolNames.includes(t.name)) return false;
    if (
      t.name === "manageWorkspaceProject" &&
      t.args &&
      typeof t.args === "object" &&
      (t.args as { action?: unknown }).action === "list"
    ) {
      return false;
    }
    const result = t.result;
    if (!result || typeof result !== "object") return false;
    const rec = result as {
      error?: unknown;
      success?: unknown;
      proposed?: unknown;
      ok?: unknown;
      completed?: unknown;
      cancelled?: unknown;
      drafted?: unknown;
      synced?: unknown;
      created?: unknown;
      updated?: unknown;
    };
    if (rec.error) return false;
    return (
      rec.success === true ||
      rec.proposed === true ||
      rec.ok === true ||
      rec.completed === true ||
      rec.cancelled === true ||
      rec.drafted === true ||
      rec.synced === true ||
      rec.created === true ||
      rec.updated === true
    );
  });
}

function hasAffirmativeSentenceClaim(reply: string, claimRe: RegExp): boolean {
  const trimmed = reply.trim();
  if (!trimmed) return false;
  const sentences = trimmed
    .split(/(?<=[.!?\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    if (sentence.endsWith("?")) continue;
    if (CLAIM_NEGATION_OR_OFFER_RE.test(sentence)) continue;
    if (claimRe.test(sentence)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects whether an LLM reply claims a task was created without tool backing.
 */
export function hasUnverifiedTaskCreateClaim(reply: string): boolean {
  return hasAffirmativeSentenceClaim(reply, TASK_CREATE_CLAIM_RE);
}

/**
 * Replaces unverified task-create claims when createTask did not succeed in the turn.
 */
export function guardUnverifiedTaskCreateReply(
  reply: string,
  executedTools: ExecutedToolRecord[],
): string {
  if (hasToolSuccessOrProposal(executedTools, ["createTask"])) return reply;
  if (!hasUnverifiedTaskCreateClaim(reply)) return reply;
  return "I did not save that task. Say the task title once more and I will add it.";
}

/**
 * Detects whether an LLM reply claims a habit was created without tool backing.
 */
export function hasUnverifiedHabitCreateClaim(reply: string): boolean {
  return hasAffirmativeSentenceClaim(reply, HABIT_CREATE_CLAIM_RE);
}

/**
 * Replaces unverified habit-create claims when addHabitDefinition did not succeed in the turn.
 */
export function guardUnverifiedHabitCreateReply(
  reply: string,
  executedTools: ExecutedToolRecord[],
): string {
  if (hasToolSuccessOrProposal(executedTools, ["addHabitDefinition"])) {
    return reply;
  }
  if (!hasUnverifiedHabitCreateClaim(reply)) return reply;
  return "I did not create that habit. Say the habit name once more and I will add it.";
}

/**
 * Detects whether an LLM reply claims a reminder was created without tool backing.
 */
export function hasUnverifiedReminderCreateClaim(reply: string): boolean {
  return hasAffirmativeSentenceClaim(reply, REMINDER_CREATE_CLAIM_RE);
}

/**
 * Replaces unverified reminder-create claims when createReminder did not succeed in the turn.
 */
export function guardUnverifiedReminderCreateReply(
  reply: string,
  executedTools: ExecutedToolRecord[],
): string {
  if (hasToolSuccessOrProposal(executedTools, ["createReminder"])) {
    return reply;
  }
  if (!hasUnverifiedReminderCreateClaim(reply)) return reply;
  return "I did not schedule that reminder. Tell me the reminder and time once more and I will save it.";
}

/**
 * Detects whether an LLM reply claims a target or goal was saved without tool backing.
 */
export function hasUnverifiedGoalSaveClaim(reply: string): boolean {
  return hasAffirmativeSentenceClaim(reply, GOAL_SAVE_CLAIM_RE);
}

/**
 * Replaces unverified goal/target save claims when saveLifeGoal / proposeGoalUpdate did not succeed or propose.
 */
export function guardUnverifiedGoalSaveReply(
  reply: string,
  executedTools: ExecutedToolRecord[],
): string {
  if (
    hasToolSuccessOrProposal(executedTools, [
      "saveLifeGoal",
      "proposeGoalUpdate",
      "updateLifeGoal",
      "decomposeGoal",
      "executeProposal",
    ])
  ) {
    return reply;
  }
  if (!hasUnverifiedGoalSaveClaim(reply)) return reply;
  return "I did not save that target. Tell me the target and amount once more and I will save it.";
}

function stripOrReplaceUnverifiedClaim(
  reply: string,
  claimRe: RegExp,
  executedTools: ExecutedToolRecord[],
  validTools: readonly string[],
  fallbackMessage: string,
): { text: string; triggered: boolean } {
  if (hasToolSuccessOrProposal(executedTools, validTools)) {
    return { text: reply, triggered: false };
  }
  if (!hasAffirmativeSentenceClaim(reply, claimRe)) {
    return { text: reply, triggered: false };
  }

  const sentences = reply
    .trim()
    .split(/(?<=[.!?\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = sentences.filter((sentence) => {
    if (sentence.endsWith("?")) return true;
    if (CLAIM_NEGATION_OR_OFFER_RE.test(sentence)) return true;
    return !claimRe.test(sentence);
  });

  if (kept.length > 0 && kept.join(" ").length >= 12) {
    return { text: `${kept.join(" ")} ${fallbackMessage}`, triggered: true };
  }
  return { text: fallbackMessage, triggered: true };
}

const ALL_WRITE_TOOLS = [
  "createTask",
  "updateTask",
  "completeTask",
  "addHabitDefinition",
  "logHabit",
  "updateHabitDefinition",
  "createReminder",
  "cancelReminder",
  "saveLifeGoal",
  "proposeGoalUpdate",
  "updateLifeGoal",
  "decomposeGoal",
  "setScheduleWindow",
  "manageLifeArea",
  "manageWorkspaceProject",
  "updateWorkspaceProject",
  "logExpense",
  "logLoanPayment",
  "voidFinanceEntry",
  "resetLoanPayments",
  "executeProposal",
  "createCalendarEvent",
  "updateCalendarEvent",
  "proposeDeleteCalendarEvent",
  "syncScheduleWindowsToGoogleCalendar",
  "createGmailDraft",
  "logJobApplication",
] as const;

/**
 * Detects whether an assistant reply claims a mutation happened without a verified tool receipt.
 */
export function detectUnverifiedMutationClaim(
  reply: string,
  opts: {
    verifiedApprovalExecuted: boolean;
    executedTools: ExecutedToolRecord[];
  },
): string | null {
  if (!opts.verifiedApprovalExecuted && hasUnverifiedApprovalClaim(reply)) {
    return "approval";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, ["createTask"]) &&
    hasUnverifiedTaskCreateClaim(reply)
  ) {
    return "task_create";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "updateTask",
      "completeTask",
      "createTask",
      "executeProposal",
    ]) &&
    hasAffirmativeSentenceClaim(reply, TASK_MUTATION_CLAIM_RE)
  ) {
    return "task_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, ["addHabitDefinition"]) &&
    hasUnverifiedHabitCreateClaim(reply)
  ) {
    return "habit_create";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "logHabit",
      "updateHabitDefinition",
      "addHabitDefinition",
      "executeProposal",
    ]) &&
    hasAffirmativeSentenceClaim(reply, HABIT_MUTATION_CLAIM_RE)
  ) {
    return "habit_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, ["createReminder"]) &&
    hasUnverifiedReminderCreateClaim(reply)
  ) {
    return "reminder_create";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "cancelReminder",
      "createReminder",
    ]) &&
    hasAffirmativeSentenceClaim(reply, REMINDER_MUTATION_CLAIM_RE)
  ) {
    return "reminder_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "saveLifeGoal",
      "proposeGoalUpdate",
      "updateLifeGoal",
      "decomposeGoal",
      "executeProposal",
    ]) &&
    hasUnverifiedGoalSaveClaim(reply)
  ) {
    return "goal_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "manageWorkspaceProject",
      "updateWorkspaceProject",
    ]) &&
    hasAffirmativeSentenceClaim(reply, PROJECT_MUTATION_CLAIM_RE)
  ) {
    return "project_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, [
      "createCalendarEvent",
      "updateCalendarEvent",
      "proposeDeleteCalendarEvent",
      "syncScheduleWindowsToGoogleCalendar",
      "setScheduleWindow",
      "executeProposal",
    ]) &&
    hasAffirmativeSentenceClaim(reply, CALENDAR_MUTATION_CLAIM_RE)
  ) {
    return "calendar_mutation";
  }
  if (
    !hasToolSuccessOrProposal(opts.executedTools, ["createGmailDraft"]) &&
    hasAffirmativeSentenceClaim(reply, GMAIL_DRAFT_CLAIM_RE)
  ) {
    return "gmail_draft";
  }
  if (
    GENERIC_CREATE_CLAIM_RE.test(reply.trim()) &&
    !hasToolSuccessOrProposal(opts.executedTools, ALL_WRITE_TOOLS)
  ) {
    return "generic_mutation";
  }
  return null;
}

export function applyOutboundReplyGuards(
  reply: string,
  opts: {
    verifiedApprovalExecuted: boolean;
    executedTools: ExecutedToolRecord[];
  },
): string {
  let guarded = guardUnverifiedApprovalReply(
    reply,
    opts.verifiedApprovalExecuted,
  );
  guarded = guardUnverifiedTaskCreateReply(guarded, opts.executedTools);
  guarded = guardUnverifiedHabitCreateReply(guarded, opts.executedTools);
  guarded = guardUnverifiedReminderCreateReply(guarded, opts.executedTools);
  guarded = guardUnverifiedGoalSaveReply(guarded, opts.executedTools);

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    TASK_MUTATION_CLAIM_RE,
    opts.executedTools,
    ["updateTask", "completeTask", "createTask", "executeProposal"],
    "I did not update or complete that task in the database yet. Tell me the task title and exact change.",
  ).text;

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    HABIT_MUTATION_CLAIM_RE,
    opts.executedTools,
    [
      "logHabit",
      "updateHabitDefinition",
      "addHabitDefinition",
      "executeProposal",
    ],
    "I did not log or update that habit yet. Tell me which habit to update.",
  ).text;

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    REMINDER_MUTATION_CLAIM_RE,
    opts.executedTools,
    ["cancelReminder", "createReminder"],
    "I did not change that reminder yet. Tell me which reminder to update.",
  ).text;

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    PROJECT_MUTATION_CLAIM_RE,
    opts.executedTools,
    ["manageWorkspaceProject", "updateWorkspaceProject"],
    "I did not create or update that project yet. Tell me the project title and changes.",
  ).text;

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    CALENDAR_MUTATION_CLAIM_RE,
    opts.executedTools,
    [
      "createCalendarEvent",
      "updateCalendarEvent",
      "proposeDeleteCalendarEvent",
      "syncScheduleWindowsToGoogleCalendar",
      "setScheduleWindow",
      "executeProposal",
    ],
    "I did not change your calendar yet. Tell me the event details and I will update it.",
  ).text;

  guarded = stripOrReplaceUnverifiedClaim(
    guarded,
    GMAIL_DRAFT_CLAIM_RE,
    opts.executedTools,
    ["createGmailDraft"],
    "I did not create a Gmail draft yet. Tell me the recipient and message details to draft it.",
  ).text;

  if (
    GENERIC_CREATE_CLAIM_RE.test(guarded.trim()) &&
    !hasToolSuccessOrProposal(opts.executedTools, ALL_WRITE_TOOLS)
  ) {
    guarded =
      "I did not save anything to the database in that turn. Repeat the item and update you want, and I will execute it.";
  }

  return formatOutboundMessage(guarded, "web");
}

function parseMessageMetadata(raw: unknown): ChatMessageMetadata | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  let question: ChatQuestionMetadata | undefined;

  if (obj.question && typeof obj.question === "object") {
    const q = obj.question as Record<string, unknown>;
    if (typeof q.text === "string" && Array.isArray(q.options)) {
      const options = q.options.filter(
        (o): o is string => typeof o === "string",
      );
      if (options.length > 0) {
        question = {
          text: q.text,
          options,
          topic: typeof q.topic === "string" ? q.topic : undefined,
          answeredAt:
            typeof q.answeredAt === "string" ? q.answeredAt : undefined,
        };
      }
    }
  }

  let route: RouteTrace | undefined;
  if (obj.route && typeof obj.route === "object" && !Array.isArray(obj.route)) {
    const r = obj.route as Record<string, unknown>;
    if (
      r.mode === "auto" &&
      typeof r.entry === "string" &&
      Array.isArray(r.plan) &&
      Array.isArray(r.agents)
    ) {
      route = obj.route as RouteTrace;
    }
  }

  const actionChips = sanitizeActionChips(obj.actionChips);

  if (!question && !route && actionChips.length === 0) {
    return null;
  }

  return {
    ...(question ? { question } : {}),
    ...(route ? { route } : {}),
    ...(actionChips.length > 0 ? { actionChips } : {}),
  };
}

const PROPOSAL_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "via",
  "was",
  "are",
  "that",
  "this",
  "from",
  "into",
  "your",
  "please",
  "jarvis",
]);

/**
 * Returns true when semantic pgvector retrieval can be skipped safely:
 * - Bare affirmatives ("yes", "approve", "confirm")
 * - Short commands (< 6 words)
 * - Inputs explicitly matching a pending proposal
 */
export function shouldSkipMemorySearch(
  cleanInput: string,
  pendingProposals: Array<
    Pick<JarvisProposalRecord, "id" | "summary" | "kind">
  >,
): boolean {
  if (isBareAffirmative(cleanInput)) {
    return true;
  }

  const words = cleanInput.trim().split(/\s+/).filter(Boolean);
  if (words.length < 6) {
    return true;
  }

  if (pendingProposals.length === 0) {
    return false;
  }

  const lowerInput = cleanInput.toLowerCase();
  if (
    pendingProposals.some(
      (p) => p.id.trim().length > 0 && lowerInput.includes(p.id.toLowerCase()),
    )
  ) {
    return true;
  }

  if (pendingProposals.length === 1) {
    if (
      /\b(approve|confirm|execute|skip|reject|proposal)\b/i.test(lowerInput)
    ) {
      return true;
    }

    const summaryTokens = pendingProposals[0]!.summary
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !PROPOSAL_STOPWORDS.has(t));

    if (
      summaryTokens.some(
        (token) => /^\d+$/.test(token) && lowerInput.includes(token),
      )
    ) {
      return true;
    }

    const matchCount = summaryTokens.filter((token) =>
      lowerInput.includes(token),
    ).length;
    if (matchCount >= 2) {
      return true;
    }
  }

  return false;
}

/**
 * Formats stored profile state and pending proposals as system context.
 */
export async function buildProfileSystemContext(
  snapshot?: UserProfileSnapshot,
  client?: ProposalPrismaClient,
  preloaded?: {
    finance?: {
      loan: {
        isConfigured: boolean;
        totalPrincipalRupees: number | null;
        totalPaidRupees: number;
        remainingBalanceRupees: number | null;
      };
    } | null;
    pendingProposals?: JarvisProposalRecord[];
  },
): Promise<{ content: string; profile: UserProfileSnapshot }> {
  const profile = snapshot ?? (await getUserProfileSnapshot(client));
  const [finance, pendingProposals] = await Promise.all([
    preloaded && preloaded.finance !== undefined
      ? Promise.resolve(preloaded.finance)
      : getFinanceSummary(client).catch(() => null),
    preloaded && preloaded.pendingProposals !== undefined
      ? Promise.resolve(preloaded.pendingProposals)
      : listPendingProposals(client).catch(() => []),
  ]);

  const goalsText =
    profile.goals.length > 0
      ? profile.goals
          .map((g) => {
            const valParts: string[] = [];
            if (g.current !== null) valParts.push(`current=${g.current}`);
            if (g.target !== null) valParts.push(`target=${g.target}`);
            if (g.unit) valParts.push(g.unit);
            if (g.note) valParts.push(`(${g.note})`);
            return `- [${g.kind}] ${g.title}: ${valParts.join(" ") || "configured"}`;
          })
          .join("\n")
      : "- NONE STORED (all financial & life targets are unset)";

  const habitsText =
    profile.habits.length > 0
      ? profile.habits
          .map(
            (h) =>
              `- ${h.name} (target ${h.targetDays}d/wk${h.description ? ` — ${h.description}` : ""})`,
          )
          .join("\n")
      : "- NONE STORED (no daily habits defined yet)";

  const scheduleText =
    profile.scheduleWindows.length > 0
      ? profile.scheduleWindows
          .map(
            (w) =>
              `- [${w.kind}] ${w.name}: ${w.weekdays.join(", ")} ${w.startTime}${w.endTime ? `–${w.endTime}` : ""} IST`,
          )
          .join("\n")
      : "- NONE STORED (no schedule windows defined yet)";

  const loanLine =
    finance &&
    finance.loan.isConfigured &&
    finance.loan.totalPrincipalRupees !== null
      ? `Principal ${formatINR(finance.loan.totalPrincipalRupees)}, Paid ${formatINR(finance.loan.totalPaidRupees)}, Remaining ${formatINR(finance.loan.remainingBalanceRupees ?? 0)}`
      : "UNSET (no loan principal saved)";

  const proposalsText =
    pendingProposals.length > 0
      ? pendingProposals
          .map((p) => `- [${p.id}] [${p.kind}] ${p.summary}`)
          .join("\n")
      : "- None pending";

  const content = `[LIVE USER PROFILE & PROPOSAL QUEUE]
Profile empty: ${profile.isEmpty ? "YES" : "NO"}
Missing slots: ${profile.missingSlots.length > 0 ? profile.missingSlots.join(", ") : "None"}

Stored Goals:
${goalsText}

Loan Status: ${loanLine}

Stored Habits:
${habitsText}

Stored Schedule Windows:
${scheduleText}

Pending Proposals Awaiting Approval:
${proposalsText}

RULES:
- Never guess or invent numbers, habits, or schedules not listed above.
- If a needed fact is missing or ambiguous, call \`askUser\` with one question and 2-5 concise options.
- \`logExpense\`, \`logLoanPayment\`, \`voidFinanceEntry\`, and \`resetLoanPayments\` only queue proposals; nothing is written, voided, or reset until approved. Always quote the exact rupee amount the user gave.
- You may ONLY claim a proposal was approved, voided, or reset if \`executeProposal\` returned \`{ ok: true }\` in this turn. Never print "✅ approved" or say a ledger write succeeded without a committed transaction result.`;

  return { content, profile };
}

/**
 * Retrieves the last n chat messages for Center and Brain interfaces.
 */
export async function getRecentChatMessages(
  limit = 10,
): Promise<ChatMessageRecord[]> {
  const prisma = getPrisma();
  const messages = await prisma.jarvisMessage.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });

  return messages.reverse().map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    metadata: parseMessageMetadata(m.metadata),
    createdAt: m.createdAt,
  }));
}

/**
 * Retrieves a single JarvisMessage by ID (used for Telegram inline option clicks).
 */
export async function getChatMessageById(
  id: string,
): Promise<ChatMessageRecord | null> {
  const prisma = getPrisma();
  const msg = await prisma.jarvisMessage.findUnique({ where: { id } });
  if (!msg) return null;
  return {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    metadata: parseMessageMetadata(msg.metadata),
    createdAt: msg.createdAt,
  };
}

/**
 * Marks a question message as answered so repeated Telegram callbacks cannot re-submit it.
 */
export async function markQuestionMessageAnswered(
  id: string,
  client?: ChatServicePrismaClient,
): Promise<void> {
  const prisma = client ?? (getPrisma() as unknown as ChatServicePrismaClient);
  const msg = await prisma.jarvisMessage.findUnique({ where: { id } });
  if (!msg) return;
  const meta = parseMessageMetadata(msg.metadata);
  if (!meta?.question || meta.question.answeredAt) return;

  await prisma.jarvisMessage.update({
    where: { id },
    data: {
      metadata: {
        question: {
          ...meta.question,
          answeredAt: new Date().toISOString(),
        },
        ...(meta.route ? { route: meta.route } : {}),
      },
    },
  });
}

/**
 * Clears chat history.
 */
export async function clearChatMessages(): Promise<void> {
  const prisma = getPrisma();
  await prisma.jarvisMessage.deleteMany({});
}

const FALLBACK_ONBOARDING_QUESTION: PendingQuestionPrompt = {
  question:
    "I don't have any personal targets, habits, or schedules saved yet. Which would you like to set up first?",
  options: [
    "Loan & debt target",
    "Monthly income target",
    "Daily habits",
    "Workout or study schedule",
  ],
  topic: "onboarding_start",
};

/**
 * When Center opens for the first time with an empty profile and empty transcript,
 * asks the first onboarding question via askUser (with safe neutral fallback if LLM is unconfigured).
 */
export async function ensureInitialOnboardingQuestion(options?: {
  completionFn?: Parameters<typeof executeToolLoop>[1] extends infer T
    ? T extends { completionFn?: infer C }
      ? C
      : never
    : never;
}): Promise<ChatMessageRecord | null> {
  const prisma = getPrisma();
  const existingCount = await prisma.jarvisMessage.count();
  if (existingCount > 0) {
    return null;
  }

  const { content: profileContext, profile } =
    await buildProfileSystemContext();
  if (!profile.isEmpty) {
    return null;
  }

  let questionPrompt: PendingQuestionPrompt = FALLBACK_ONBOARDING_QUESTION;
  let replyContent = FALLBACK_ONBOARDING_QUESTION.question;

  try {
    const [activePersona, jarvisSettings] = await Promise.all([
      getActivePersona(),
      getJarvisSettings().catch(() => null),
    ]);
    const assistantName = resolveAssistantName(jarvisSettings);
    const loopResult = await executeToolLoop(
      [
        {
          role: "system",
          content: interpolateAssistantName(
            activePersona.systemPrompt,
            assistantName,
          ),
        },
        {
          role: "system",
          content: formatAssistantIdentityPromptBlock(assistantName),
        },
        { role: "system", content: profileContext },
        {
          role: "user",
          content: interpolateAssistantName(
            "This is the first time opening {{ASSISTANT_NAME}} with an empty profile. Ask me one concise onboarding question using askUser with 2 to 5 option labels so we can start saving my targets.",
            assistantName,
          ),
        },
      ],
      {
        hasUserAnswer: false,
        definedHabitNames: [],
        completionFn: options?.completionFn,
      },
    );

    if (loopResult.pendingQuestion) {
      questionPrompt = loopResult.pendingQuestion;
      replyContent = loopResult.reply;
    }
  } catch (err) {
    console.warn(
      "[JARVIS ChatService] Initial onboarding LLM question unavailable, using neutral onboarding prompt:",
      err,
    );
  }

  const saved = await prisma.jarvisMessage.create({
    data: {
      role: "assistant",
      content: replyContent,
      metadata: {
        question: {
          text: questionPrompt.question,
          options: questionPrompt.options,
          topic: questionPrompt.topic,
        },
      },
    },
  });

  return {
    id: saved.id,
    role: saved.role,
    content: saved.content,
    metadata: parseMessageMetadata(saved.metadata),
    createdAt: saved.createdAt,
  };
}

export interface ChatSubmissionOptions {
  voiceMode?: boolean;
  channel?: JarvisChannel;
  orchestrationMode?: OrchestrationMode;
  forceAutoMode?: boolean;
  /** Pre-loaded Redis/DB hot context (skips redundant MGET and JarvisSettings read). */
  hotContext?: HotJarvisTurnContext | null;
  /** Optional Redis override for `jarvis:pending-slot:<channel>` in tests. */
  pendingSlotRedis?: HotCacheRedisClient | null;
  /** Enables single forced-tool retry even when `runGraphFn` is injected (for tests). */
  enableHallucinationRetry?: boolean;
  /** Ephemeral phonetic candidate hint for LLM/agents; never persisted to JarvisMessage. */
  asrAlternativesHint?: string;
  /** Upfront assistant message UUID when deferring DB inserts off the critical path. */
  assistantMessageId?: string;
  /** Return `persistTurnFn` instead of blocking on `jarvisMessage.create` calls. */
  deferPersistence?: boolean;
  prisma?: ChatServicePrismaClient;
  completionFn?: Parameters<typeof executeToolLoop>[1] extends infer T
    ? T extends { completionFn?: infer C }
      ? C
      : never
    : never;
  streamCompletionFn?: Parameters<typeof executeToolLoop>[1] extends infer T
    ? T extends { streamCompletionFn?: infer S }
      ? S
      : never
    : never;
  streamHooks?: GraphStreamHooks;
  runGraphFn?: (input: RunJarvisGraphInput) => Promise<RunJarvisGraphOutput>;
  getActivePersonaFn?: typeof getActivePersona;
  searchSimilarMemoryFn?: typeof searchSimilarMemory;
  extractFactsFn?: typeof extractAndSaveFactsInline;
  skipFactExtraction?: boolean;
  signal?: AbortSignal;
}

export async function runDeferredFactExtraction(
  cleanInput: string,
  replyText: string,
  retrievedMemories: MemoryChunk[],
  extractFn: typeof extractAndSaveFactsInline = extractAndSaveFactsInline,
): Promise<string[]> {
  try {
    return await extractFn(cleanInput, replyText, retrievedMemories);
  } catch (err) {
    console.warn("[JARVIS ChatService] Deferred fact extraction error:", err);
    return [];
  }
}

function buildApprovedProposalReply(
  resolutionMessage: string,
  financeSummary: FinanceSummaryData | undefined,
  updatedTotals: {
    paidRupees: number;
    remainingRupees: number | null;
    isConfigured: boolean;
  } | null,
  voiceMode?: boolean,
): string {
  const base = voiceMode
    ? resolutionMessage.replace(/^✅\s*/, "")
    : `✅ ${resolutionMessage}`;
  const paid =
    financeSummary?.loan.totalPaidRupees ?? updatedTotals?.paidRupees ?? null;
  const remaining =
    financeSummary?.loan.remainingBalanceRupees ??
    updatedTotals?.remainingRupees ??
    null;
  const configured =
    financeSummary?.loan.isConfigured ?? updatedTotals?.isConfigured ?? false;

  if (paid === null) {
    return base;
  }

  if (configured && remaining !== null) {
    return `${base}. Loan paid is now ${formatINR(paid)}, with ${formatINR(remaining)} remaining.`;
  }

  return `${base}. Total loan paid is now ${formatINR(paid)}.`;
}

type PreparedChatTurn =
  | {
      kind: "intercepted";
      cleanInput: string;
      response: ChatCompletionResponse;
    }
  | {
      kind: "auto_ready";
      cleanInput: string;
      channel: JarvisChannel;
      prisma: ChatServicePrismaClient;
      proposalClient: ChatServicePrismaClient | undefined;
      hotContext: HotJarvisTurnContext | null;
      pendingProposals: JarvisProposalRecord[];
      recentMessages: Array<{ role: string; content: string }>;
      definedHabitNames: string[];
      resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
      firecrawlApiKey?: string | null;
      maxParallelAgents: number;
      ragTopK: number;
      startTime: number;
    }
  | {
      kind: "ready";
      cleanInput: string;
      prisma: ChatServicePrismaClient;
      proposalClient: ChatServicePrismaClient | undefined;
      outboundMessages: LlmMessage[];
      definedHabitNames: string[];
      tier: "fast" | "reasoning";
      resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
      firecrawlApiKey?: string | null;
      retrievedMemories: MemoryChunk[];
      startTime: number;
    };

async function saveOrDeferTurnMessages(input: {
  prisma: ChatServicePrismaClient;
  userContent: string;
  assistantContent: string;
  assistantMessageId: string;
  assistantMetadata?: Record<string, unknown>;
  deferPersistence?: boolean;
}): Promise<{
  assistantMessageId: string;
  persistTurnFn?: (extraRouteMeta?: Record<string, unknown>) => Promise<void>;
}> {
  const buildMetadata = (extraRouteMeta?: Record<string, unknown>) => {
    if (!input.assistantMetadata && !extraRouteMeta) return undefined;
    const baseMeta = input.assistantMetadata ?? {};
    if (!extraRouteMeta) return baseMeta;
    const existingRoute =
      baseMeta.route && typeof baseMeta.route === "object"
        ? (baseMeta.route as Record<string, unknown>)
        : {};
    return {
      ...baseMeta,
      route: {
        ...existingRoute,
        ...extraRouteMeta,
      },
    };
  };

  if (input.deferPersistence) {
    const persistTurnFn = async (extraRouteMeta?: Record<string, unknown>) => {
      const now = Date.now();
      const mergedMeta = buildMetadata(extraRouteMeta);
      await input.prisma.jarvisMessage.create({
        data: {
          role: "user",
          content: input.userContent,
          createdAt: new Date(now),
        },
      });
      await input.prisma.jarvisMessage.create({
        data: {
          id: input.assistantMessageId,
          role: "assistant",
          content: input.assistantContent,
          createdAt: new Date(now + 1),
          ...(mergedMeta ? { metadata: mergedMeta } : {}),
        },
      });
    };
    return {
      assistantMessageId: input.assistantMessageId,
      persistTurnFn,
    };
  }

  await input.prisma.jarvisMessage.create({
    data: { role: "user", content: input.userContent },
  });
  const mergedMeta = buildMetadata();
  const savedAssistant = await input.prisma.jarvisMessage.create({
    data: {
      role: "assistant",
      content: input.assistantContent,
      ...(mergedMeta ? { metadata: mergedMeta } : {}),
    },
  });
  return { assistantMessageId: savedAssistant.id };
}

async function prepareChatTurn(
  userText: string,
  options?: ChatSubmissionOptions,
): Promise<PreparedChatTurn> {
  const cleanInput = userText.trim();
  if (!cleanInput) {
    throw new Error("Message cannot be empty.");
  }

  const startTime = performance.now();
  const prisma =
    options?.prisma ?? (getPrisma() as unknown as ChatServicePrismaClient);
  const proposalClient = options?.prisma;
  const useHotCache = !proposalClient;
  const getPersonaFn = options?.getActivePersonaFn ?? getActivePersona;
  const searchMemoryFn = options?.searchSimilarMemoryFn ?? searchSimilarMemory;
  const preloadedHotContext = options?.hotContext;
  const shouldLoadHotContext = useHotCache && preloadedHotContext === undefined;
  const upfrontAssistantId = options?.assistantMessageId ?? crypto.randomUUID();

  // Parallel Round 1: fetch history, pending proposals, and (unless preloaded) settings + Redis hot context
  const [recentRaw, pendingProposals, jarvisSettings, loadedHotContext] =
    await Promise.all([
      prisma.jarvisMessage.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
      }),
      listPendingProposals(proposalClient).catch(
        () => [] as JarvisProposalRecord[],
      ),
      preloadedHotContext
        ? Promise.resolve(preloadedHotContext.settings)
        : getJarvisSettings(proposalClient as never),
      shouldLoadHotContext
        ? loadJarvisTurnHotContext({
            ...(options?.getActivePersonaFn
              ? { loadPersona: options.getActivePersonaFn }
              : {}),
          })
        : Promise.resolve(preloadedHotContext ?? null),
    ]);

  const hotContext = loadedHotContext;

  const latestMsg = recentRaw[0] ?? null;
  const latestMeta =
    latestMsg && latestMsg.role === "assistant"
      ? parseMessageMetadata(latestMsg.metadata)
      : null;
  const hasUnansweredAskUser = Boolean(
    latestMeta?.question && !latestMeta.question.answeredAt,
  );

  if (latestMsg && hasUnansweredAskUser) {
    await markQuestionMessageAnswered(latestMsg.id, prisma);
  }

  const resolvedChannel: JarvisChannel =
    options?.channel ?? (options?.voiceMode ? "voice" : "web");

  // Pending slot disambiguation intercept (JARVIS v8 M1.3)
  if (!proposalClient || options?.pendingSlotRedis !== undefined) {
    const pendingSlot = await getPendingActionSlot(
      resolvedChannel,
      options?.pendingSlotRedis,
    );
    if (pendingSlot) {
      if (
        PROPOSAL_NEGATION_OR_REJECT_RE.test(cleanInput) &&
        cleanInput.split(/\s+/).length <= 5
      ) {
        await clearPendingActionSlot(
          resolvedChannel,
          options?.pendingSlotRedis,
        );
        const replyText = formatOutboundMessage(
          "Cancelled that pending selection. Nothing was changed.",
          options?.voiceMode ? "voice" : "web",
        );
        const persistence = await saveOrDeferTurnMessages({
          prisma,
          userContent: cleanInput,
          assistantContent: replyText,
          assistantMessageId: upfrontAssistantId,
          deferPersistence: options?.deferPersistence,
        });
        return {
          kind: "intercepted",
          cleanInput,
          response: {
            reply: replyText,
            assistantMessageId: persistence.assistantMessageId,
            provider: "system",
            model: "pending-slot",
            latencyMs: Math.round(performance.now() - startTime),
            extractedFacts: [],
            retrievedMemories: [],
            executedTools: [],
            createdProposals: [],
            pendingQuestion: null,
            mutatedDomains: [],
            ...(persistence.persistTurnFn
              ? { persistTurnFn: persistence.persistTurnFn }
              : {}),
          },
        };
      }

      const matched = matchPendingSlotCandidate(cleanInput, pendingSlot);
      await clearPendingActionSlot(resolvedChannel, options?.pendingSlotRedis);

      if (matched) {
        const slotToolCtx: ToolExecutionContext = {
          hasUserAnswer: true,
          channel: resolvedChannel,
          prisma: proposalClient,
          hotContext,
          pendingSlotRedis: options?.pendingSlotRedis,
          createdProposals: [],
          actionChips: [],
          pendingQuestion: null,
          mutatedDomains: new Set<MutatedDomain>(),
          verifiedApprovalExecuted: false,
        };
        const toolArgs: Record<string, unknown> = {
          ...(pendingSlot.partialArgs ?? {}),
        };
        if (pendingSlot.toolName === "completeTask") {
          toolArgs.taskId = matched.id;
        } else if (pendingSlot.toolName === "logHabit") {
          toolArgs.habitName = matched.title;
        } else if (pendingSlot.toolName === "updateHabitDefinition") {
          toolArgs.habitQuery = matched.title;
        } else {
          toolArgs.queryOrId = matched.id;
        }

        const slotResult = await dispatchTool(
          pendingSlot.toolName,
          JSON.stringify(toolArgs),
          slotToolCtx,
        );
        const executedTool: ExecutedToolRecord = {
          name: pendingSlot.toolName,
          args: toolArgs,
          result: slotResult,
        };
        const slotResObj = (
          slotResult && typeof slotResult === "object" ? slotResult : {}
        ) as {
          proposed?: boolean;
          summary?: string;
          message?: string;
          error?: string;
        };
        const rawSlotReply = slotResObj.error
          ? slotResObj.error
          : slotResObj.proposed
            ? `Queued proposal for **${matched.title}**: ${slotResObj.summary ?? "awaiting approval"}.`
            : pendingSlot.toolName === "completeTask"
              ? `Marked **${matched.title}** as completed.`
              : pendingSlot.toolName === "logHabit"
                ? `Logged **${matched.title}** for today.`
                : `Updated **${matched.title}**.`;
        const replyText = formatOutboundMessage(
          rawSlotReply,
          options?.voiceMode ? "voice" : "web",
        );
        const slotActionChips = sanitizeActionChips(slotToolCtx.actionChips);

        const persistence = await saveOrDeferTurnMessages({
          prisma,
          userContent: cleanInput,
          assistantContent: replyText,
          assistantMessageId: upfrontAssistantId,
          ...(slotActionChips.length > 0
            ? { assistantMetadata: { actionChips: slotActionChips } }
            : {}),
          deferPersistence: options?.deferPersistence,
        });

        return {
          kind: "intercepted",
          cleanInput,
          response: {
            reply: replyText,
            assistantMessageId: persistence.assistantMessageId,
            provider: "system",
            model: "pending-slot",
            latencyMs: Math.round(performance.now() - startTime),
            extractedFacts: [],
            retrievedMemories: [],
            executedTools: [executedTool],
            createdProposals: slotToolCtx.createdProposals,
            ...(slotActionChips.length > 0
              ? { actionChips: slotActionChips }
              : {}),
            pendingQuestion: null,
            mutatedDomains: Array.from(slotToolCtx.mutatedDomains),
            ...(persistence.persistTurnFn
              ? { persistTurnFn: persistence.persistTurnFn }
              : {}),
          },
        };
      }
    }
  }

  // Shared approval intercept ahead of LLM / LangGraph (skipped when answering an open askUser prompt)
  if (!hasUnansweredAskUser && isProposalApprovalAffirmative(cleanInput)) {
    if (pendingProposals.length === 1) {
      const target = pendingProposals[0]!;
      const resolution = await approveProposal(target.id, {
        prisma: proposalClient,
      });

      const mutatedDomains: MutatedDomain[] =
        resolution.ok && resolution.proposal
          ? mapProposalToDomains(
              resolution.proposal.kind,
              (resolution.proposal.payload ?? null) as Record<
                string,
                unknown
              > | null,
            )
          : [];

      const financeSummary =
        !options?.deferPersistence && mutatedDomains.includes("finance")
          ? await getFinanceSummary(proposalClient)
          : undefined;

      const rawReplyText = resolution.ok
        ? buildApprovedProposalReply(
            resolution.message,
            financeSummary,
            resolution.updatedTotals ?? null,
            options?.voiceMode,
          )
        : resolution.message;
      const replyText = formatOutboundMessage(
        rawReplyText,
        options?.voiceMode ? "voice" : "web",
      );

      const persistence = await saveOrDeferTurnMessages({
        prisma,
        userContent: cleanInput,
        assistantContent: replyText,
        assistantMessageId: upfrontAssistantId,
        deferPersistence: options?.deferPersistence,
      });

      return {
        kind: "intercepted",
        cleanInput,
        response: {
          reply: replyText,
          assistantMessageId: persistence.assistantMessageId,
          provider: "system",
          model: "proposal-gate",
          latencyMs: Math.round(performance.now() - startTime),
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [
            {
              name: "executeProposal",
              args: { proposalId: target.id },
              result: {
                ok: resolution.ok,
                status: resolution.status,
                updatedTotals: resolution.updatedTotals ?? null,
              },
            },
          ],
          createdProposals: [],
          pendingProposals: resolution.ok ? [] : pendingProposals,
          pendingQuestion: null,
          mutatedDomains,
          ...(financeSummary ? { financeSummary } : {}),
          ...(persistence.persistTurnFn
            ? { persistTurnFn: persistence.persistTurnFn }
            : {}),
        },
      };
    }

    if (pendingProposals.length > 1) {
      const rawReplyText = options?.voiceMode
        ? `You have ${pendingProposals.length} pending proposals, so I did not approve any automatically. Please confirm which one you want from the Approval Queue.`
        : `Multiple proposals are pending, so nothing was approved automatically:\n${pendingProposals
            .map((p, idx) => `${idx + 1}. ${stripInternalIds(p.summary)}`)
            .join(
              "\n",
            )}\n\nUse the Approval buttons or specify which proposal to execute.`;
      const replyText = formatOutboundMessage(
        rawReplyText,
        options?.voiceMode ? "voice" : "web",
      );

      const persistence = await saveOrDeferTurnMessages({
        prisma,
        userContent: cleanInput,
        assistantContent: replyText,
        assistantMessageId: upfrontAssistantId,
        deferPersistence: options?.deferPersistence,
      });

      return {
        kind: "intercepted",
        cleanInput,
        response: {
          reply: replyText,
          assistantMessageId: persistence.assistantMessageId,
          provider: "system",
          model: "proposal-gate",
          latencyMs: Math.round(performance.now() - startTime),
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [],
          createdProposals: [],
          pendingProposals,
          pendingQuestion: null,
          mutatedDomains: [],
          ...(persistence.persistTurnFn
            ? { persistTurnFn: persistence.persistTurnFn }
            : {}),
        },
      };
    }

    if (EXPLICIT_APPROVE_WORD_RE.test(cleanInput)) {
      const channelForTurnState: JarvisChannel =
        options?.channel ?? (options?.voiceMode ? "voice" : "web");
      const priorTurnState = await loadTurnState(channelForTurnState).catch(
        () => null,
      );
      const pendingQReminder = priorTurnState?.lastPendingQuestion
        ? ` Earlier I asked: ${priorTurnState.lastPendingQuestion}`
        : "";
      const replyText =
        `There are no pending proposals to approve right now. Nothing was changed in the ledger.${pendingQReminder}`.trim();

      const persistence = await saveOrDeferTurnMessages({
        prisma,
        userContent: cleanInput,
        assistantContent: replyText,
        assistantMessageId: upfrontAssistantId,
        deferPersistence: options?.deferPersistence,
      });

      await saveTurnState(channelForTurnState, {
        lastRouteClass: "approval",
        lastAgent: "proposal-gate",
        lastPendingQuestion: priorTurnState?.lastPendingQuestion ?? null,
        lastProposalIds: [],
        lastTopic: priorTurnState?.lastTopic ?? null,
      }).catch(() => {});

      return {
        kind: "intercepted",
        cleanInput,
        response: {
          reply: replyText,
          assistantMessageId: persistence.assistantMessageId,
          provider: "system",
          model: "proposal-gate",
          latencyMs: Math.round(performance.now() - startTime),
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [],
          createdProposals: [],
          pendingProposals: [],
          pendingQuestion: null,
          mutatedDomains: [],
          ...(persistence.persistTurnFn
            ? { persistTurnFn: persistence.persistTurnFn }
            : {}),
        },
      };
    }
  }

  const hasManualMock = Boolean(
    options?.completionFn || options?.streamCompletionFn,
  );
  const orchestrationMode: OrchestrationMode =
    options?.orchestrationMode ??
    (hasManualMock && !options?.forceAutoMode
      ? "manual"
      : jarvisSettings.orchestrationMode);

  if (orchestrationMode === "auto") {
    const channel: JarvisChannel =
      options?.channel ?? (options?.voiceMode ? "voice" : "web");
    const orderedHistory = recentRaw
      .slice()
      .reverse()
      .map((m) => ({
        role: m.role,
        content: m.content,
      }));

    let resolvedKeys:
      Partial<Record<LlmProviderName, string | null>> | undefined;
    let firecrawlApiKey: string | null | undefined;
    let definedHabitNames: string[] = [];

    if (hotContext) {
      resolvedKeys = {
        groq: hotContext.providerKeys.groq,
        gemini: hotContext.providerKeys.gemini,
        mistral: hotContext.providerKeys.mistral,
        openrouter: hotContext.providerKeys.openrouter,
      };
      firecrawlApiKey = hotContext.providerKeys.firecrawl;
      definedHabitNames = hotContext.profileSnapshot.habits.map((h) => h.name);
    } else {
      const loadedProfile = await getUserProfileSnapshot(proposalClient).catch(
        () => null,
      );
      definedHabitNames = loadedProfile?.habits.map((h) => h.name) ?? [];
    }

    if (!options?.runGraphFn) {
      const lastAssistantMessage = orderedHistory
        .slice()
        .reverse()
        .find(
          (m) => m.role === "assistant" && m.content.trim().length > 0,
        )?.content;
      const { classifyTurnIntent, resolveFollowUpWithContext } =
        await import("./graph/planner");
      const priorTurnState = await loadTurnState(channel).catch(() => null);
      const turnAssistantName = resolveAssistantName(
        hotContext ?? jarvisSettings,
      );
      const followUp = resolveFollowUpWithContext(
        cleanInput,
        lastAssistantMessage
          ? `${turnAssistantName}: ${lastAssistantMessage}`
          : "",
        lastAssistantMessage,
      );
      const routeClass = classifyTurnIntent(followUp.resolvedInput, {
        channel,
        recentSummary: lastAssistantMessage,
        lastAssistantMessage,
        pendingProposalsCount: pendingProposals.length,
        hasPendingQuestion: hasUnansweredAskUser,
        definedHabitNames,
      });

      const isBareAffirmative =
        /^(?:yes|yeah|yep|yup|confirm|approve|do\s+it|go\s+ahead)[.!?\s]*$/i.test(
          cleanInput,
        );
      const hasLastOffer =
        Boolean(lastAssistantMessage) &&
        (/\?\s*$/.test(lastAssistantMessage ?? "") ||
          /\b(?:would\s+you\s+like|shall\s+i|want\s+me\s+to|confirm|approve)\b/i.test(
            lastAssistantMessage ?? "",
          ));
      if (
        isBareAffirmative &&
        pendingProposals.length === 0 &&
        !hasUnansweredAskUser &&
        !hasLastOffer &&
        channel !== "voice"
      ) {
        const replyText = priorTurnState?.lastPendingQuestion
          ? `Nothing is pending approval right now. Earlier I asked: ${priorTurnState.lastPendingQuestion}`
          : "Nothing is pending approval or awaiting a confirmation right now. Let me know what you'd like to do next.";
        const persistence = await saveOrDeferTurnMessages({
          prisma,
          userContent: cleanInput,
          assistantContent: replyText,
          assistantMessageId: upfrontAssistantId,
          deferPersistence: options?.deferPersistence,
        });
        return {
          kind: "intercepted",
          cleanInput,
          response: {
            reply: replyText,
            assistantMessageId: persistence.assistantMessageId,
            provider: "system",
            model: "turn-state-guard",
            latencyMs: Math.round(performance.now() - startTime),
            extractedFacts: [],
            retrievedMemories: [],
            executedTools: [],
            createdProposals: [],
            pendingQuestion: null,
            mutatedDomains: [],
            ...(persistence.persistTurnFn
              ? { persistTurnFn: persistence.persistTurnFn }
              : {}),
          },
        };
      }

      if (routeClass === "state-query") {
        const { answerStateQuery } = await import("./state-query-service");
        const answer = await answerStateQuery(followUp.resolvedInput, {
          channel: channel === "voice" ? "voice" : "web",
          prisma: proposalClient as never,
          hotContext,
          recentSummary: lastAssistantMessage ?? "",
        });
        const actionChips = sanitizeActionChips(answer.actionChips);
        const stateRouteTrace: RouteTrace = {
          mode: "auto",
          channel,
          entry: "state_query",
          routeClass: "state-query",
          plan: [],
          agents: [],
          synthesizer: { used: false },
          sharedPrefixTokens: 0,
        };
        const assistantMetadata: Record<string, unknown> = {
          route: stateRouteTrace,
          ...(actionChips.length > 0 ? { actionChips } : {}),
        };
        const persistence = await saveOrDeferTurnMessages({
          prisma,
          userContent: cleanInput,
          assistantContent: answer.reply,
          assistantMessageId: upfrontAssistantId,
          assistantMetadata,
          deferPersistence: options?.deferPersistence,
        });
        return {
          kind: "intercepted",
          cleanInput,
          response: {
            reply: answer.reply,
            assistantMessageId: persistence.assistantMessageId,
            provider: "system",
            model: "state-query",
            latencyMs: Math.round(performance.now() - startTime),
            extractedFacts: [],
            retrievedMemories: [],
            executedTools: [],
            createdProposals: [],
            ...(actionChips.length > 0 ? { actionChips } : {}),
            pendingQuestion: null,
            mutatedDomains: [],
            routeTrace: stateRouteTrace,
            ...(persistence.persistTurnFn
              ? { persistTurnFn: persistence.persistTurnFn }
              : {}),
          },
        };
      }
    }

    return {
      kind: "auto_ready",
      cleanInput,
      channel,
      prisma,
      proposalClient,
      hotContext,
      pendingProposals,
      recentMessages: orderedHistory,
      definedHabitNames,
      resolvedKeys,
      firecrawlApiKey,
      maxParallelAgents: jarvisSettings.maxParallelAgents,
      ragTopK: jarvisSettings.ragTopK,
      startTime,
    };
  }

  // Manual mode: word-count fast/reasoning tier + upfront top-5 pgvector lookup
  const skipMemory = shouldSkipMemorySearch(cleanInput, pendingProposals);
  const memoryPromise: Promise<MemoryChunk[]> = skipMemory
    ? Promise.resolve([])
    : searchMemoryFn(cleanInput, 5).catch((err) => {
        console.warn(
          "[JARVIS ChatService] Semantic memory retrieval failed:",
          err,
        );
        return [] as MemoryChunk[];
      });

  let activePersonaPrompt: string;
  let profileSnapshot: UserProfileSnapshot;
  let preloadedFinance: {
    loan: {
      isConfigured: boolean;
      totalPrincipalRupees: number | null;
      totalPaidRupees: number;
      remainingBalanceRupees: number | null;
    };
  } | null = null;
  let retrievedMemories: MemoryChunk[];
  let resolvedKeys: Partial<Record<LlmProviderName, string | null>> | undefined;
  let firecrawlApiKey: string | null | undefined;

  if (hotContext) {
    retrievedMemories = await memoryPromise;
    activePersonaPrompt = hotContext.persona.systemPrompt;
    profileSnapshot = hotContext.profileSnapshot;
    const loan = compactProfileToLoanTotals(hotContext.compactProfile);
    preloadedFinance = {
      loan: {
        isConfigured: loan.isConfigured,
        totalPrincipalRupees: loan.totalPrincipalRupees,
        totalPaidRupees: loan.paidRupees,
        remainingBalanceRupees: loan.remainingRupees,
      },
    };
    resolvedKeys = {
      groq: hotContext.providerKeys.groq,
      gemini: hotContext.providerKeys.gemini,
      mistral: hotContext.providerKeys.mistral,
      openrouter: hotContext.providerKeys.openrouter,
    };
    firecrawlApiKey = hotContext.providerKeys.firecrawl;
  } else {
    const [activePersona, loadedProfile, loadedFinance, loadedMemories] =
      await Promise.all([
        getPersonaFn(),
        getUserProfileSnapshot(proposalClient),
        getFinanceSummary(proposalClient).catch(() => null),
        memoryPromise,
      ]);
    activePersonaPrompt = activePersona.systemPrompt;
    profileSnapshot = loadedProfile;
    preloadedFinance = loadedFinance;
    retrievedMemories = loadedMemories;
  }

  const [profileInfo] = await Promise.all([
    buildProfileSystemContext(profileSnapshot, proposalClient, {
      finance: preloadedFinance,
      pendingProposals,
    }),
  ]);

  const orderedHistory = recentRaw.slice().reverse();

  const manualSalutation = resolveUserSalutation(hotContext ?? jarvisSettings);
  const manualAssistantName = resolveAssistantName(
    hotContext ?? jarvisSettings,
  );

  const outboundMessages: LlmMessage[] = [
    {
      role: "system",
      content: interpolateAssistantName(
        activePersonaPrompt,
        manualAssistantName,
      ),
    },
    {
      role: "system",
      content: formatUserSalutationPromptBlock(manualSalutation),
    },
    {
      role: "system",
      content: formatAssistantIdentityPromptBlock(manualAssistantName),
    },
    {
      role: "system",
      content: profileInfo.content,
    },
  ];

  if (options?.voiceMode) {
    outboundMessages.push({
      role: "system",
      content: `[VOICE MODE] You are speaking aloud on a live voice call with ${manualSalutation}. Respond conversationally in at most 3 to 4 crisp spoken sentences. Never use raw markdown, bullet lists, tables, code blocks, or emojis. Never invent meaning or silently execute a mutation if a spoken word, proper noun, or rupee number looks misheard or out of context (for example, 'load amount' vs 'loan amount'). Echo what you heard in one short sentence and ask ${manualSalutation} to confirm.`,
    });
  }

  if (retrievedMemories.length > 0) {
    const memoryContext = retrievedMemories
      .map((m) => `- [${m.category}] ${m.content}`)
      .join("\n");

    outboundMessages.push({
      role: "system",
      content: `[RELEVANT RETRIEVED KNOWLEDGE MEMORY]\n${memoryContext}`,
    });
  }

  for (const hist of orderedHistory) {
    if (hist.role === "user" || hist.role === "assistant") {
      outboundMessages.push({
        role: hist.role as "user" | "assistant",
        content: hist.content,
      });
    }
  }

  outboundMessages.push({
    role: "user",
    content: options?.asrAlternativesHint
      ? `${cleanInput}\n${options.asrAlternativesHint}`
      : cleanInput,
  });

  const wordCount = cleanInput.split(/\s+/).filter(Boolean).length;

  return {
    kind: "ready",
    cleanInput,
    prisma,
    proposalClient,
    outboundMessages,
    definedHabitNames: profileInfo.profile.habits.map((h) => h.name),
    tier: wordCount < 6 ? "fast" : "reasoning",
    resolvedKeys,
    firecrawlApiKey,
    retrievedMemories,
    startTime,
  };
}

async function runAutoModeTurn(
  prepared: Extract<PreparedChatTurn, { kind: "auto_ready" }>,
  mergedHooks?: GraphStreamHooks,
  options?: ChatSubmissionOptions,
): Promise<Omit<ChatCompletionResponse, "extractedFacts">> {
  const runGraph = options?.runGraphFn ?? runJarvisGraph;
  const runtimeContext = {
    prisma: prepared.proposalClient,
    hotContext: prepared.hotContext,
    pendingSlotRedis: options?.pendingSlotRedis,
    pendingProposals: prepared.pendingProposals,
    resolvedKeys: prepared.resolvedKeys,
    firecrawlApiKey: prepared.firecrawlApiKey,
    definedHabitNames: prepared.definedHabitNames,
    maxParallelAgents: prepared.maxParallelAgents,
    ragTopK: prepared.ragTopK,
    asrAlternativesHint: options?.asrAlternativesHint,
    signal: options?.signal,
    streamHooks: mergedHooks,
  };

  let graphResult = await runGraph({
    userInput: prepared.cleanInput,
    channel: prepared.channel,
    recentMessages: prepared.recentMessages,
    runtimeContext,
  });

  const claimViolation = detectUnverifiedMutationClaim(graphResult.reply, {
    verifiedApprovalExecuted: graphResult.verifiedApprovalExecuted,
    executedTools: graphResult.executedTools,
  });

  const shouldRetryForToolReceipt =
    Boolean(claimViolation) &&
    (!options?.runGraphFn || Boolean(options?.enableHallucinationRetry)) &&
    graphResult.executedTools.length === 0 &&
    !graphResult.pendingQuestion;

  if (shouldRetryForToolReceipt) {
    const retried = await runGraph({
      userInput: `${prepared.cleanInput}\n\n[SYSTEM RETRY — TOOL RECEIPT REQUIRED] Your previous draft claimed a mutation succeeded (${claimViolation}), but zero matching write tools executed. Call the exact tool right now to execute the mutation or ask concisely what to update without claiming completion.`,
      channel: prepared.channel,
      recentMessages: prepared.recentMessages,
      runtimeContext,
    }).catch(() => null);
    if (retried) {
      graphResult = retried;
    }
  }

  const replyText = applyOutboundReplyGuards(graphResult.reply, {
    verifiedApprovalExecuted: graphResult.verifiedApprovalExecuted,
    executedTools: graphResult.executedTools,
  });

  const actionChips = sanitizeActionChips(graphResult.actionChips);
  const places = (
    await import("./places/places-service")
  ).placesPayloadFromToolResults(graphResult.executedTools);

  const assistantMetadata: Record<string, unknown> = {
    route: graphResult.routeTrace,
    ...(actionChips.length > 0 ? { actionChips } : {}),
    ...(places ? { places } : {}),
    ...(graphResult.pendingQuestion
      ? {
          question: {
            text: graphResult.pendingQuestion.question,
            options: graphResult.pendingQuestion.options,
            ...(graphResult.pendingQuestion.topic
              ? { topic: graphResult.pendingQuestion.topic }
              : {}),
          },
        }
      : {}),
  };

  const assistantMessageId = options?.assistantMessageId ?? crypto.randomUUID();
  await saveTurnState(prepared.channel, {
    lastRouteClass: graphResult.routeTrace.routeClass,
    lastAgent: graphResult.routeTrace.agents[0]?.agent,
    lastPendingQuestion: graphResult.pendingQuestion?.question ?? null,
    lastProposalIds: graphResult.createdProposals.map((p) => p.id),
    lastTopic: prepared.cleanInput.slice(0, 80),
  }).catch(() => {});
  const [persistence, financeSummary, pendingProposals] = await Promise.all([
    saveOrDeferTurnMessages({
      prisma: prepared.prisma,
      userContent: prepared.cleanInput,
      assistantContent: replyText,
      assistantMessageId,
      assistantMetadata,
      deferPersistence: options?.deferPersistence,
    }),
    !options?.deferPersistence && graphResult.mutatedDomains.includes("finance")
      ? getFinanceSummary(prepared.proposalClient)
      : Promise.resolve(undefined),
    !options?.deferPersistence &&
    (graphResult.createdProposals.length > 0 ||
      graphResult.verifiedApprovalExecuted)
      ? listPendingProposals(prepared.proposalClient).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  return {
    reply: replyText,
    assistantMessageId: persistence.assistantMessageId,
    provider: graphResult.provider,
    model: graphResult.model,
    latencyMs: graphResult.latencyMs,
    retrievedMemories: [],
    executedTools: graphResult.executedTools,
    createdProposals: graphResult.createdProposals,
    ...(actionChips.length > 0 ? { actionChips } : {}),
    ...(places ? { places } : {}),
    ...(pendingProposals ? { pendingProposals } : {}),
    pendingQuestion: graphResult.pendingQuestion
      ? {
          ...graphResult.pendingQuestion,
          messageId: persistence.assistantMessageId,
        }
      : null,
    mutatedDomains: graphResult.mutatedDomains,
    ...(financeSummary ? { financeSummary } : {}),
    routeTrace: graphResult.routeTrace,
    ...(persistence.persistTurnFn
      ? { persistTurnFn: persistence.persistTurnFn }
      : {}),
  };
}

async function persistTurnOutcome(
  prepared: Extract<PreparedChatTurn, { kind: "ready" }>,
  loopResult: Awaited<ReturnType<typeof executeToolLoop>>,
  options?: ChatSubmissionOptions,
): Promise<Omit<ChatCompletionResponse, "extractedFacts">> {
  const replyText = applyOutboundReplyGuards(loopResult.reply, {
    verifiedApprovalExecuted: loopResult.verifiedApprovalExecuted,
    executedTools: loopResult.executedTools,
  });

  const actionChips = sanitizeActionChips(loopResult.actionChips);
  const assistantMetadata =
    loopResult.pendingQuestion || actionChips.length > 0
      ? {
          ...(loopResult.pendingQuestion
            ? {
                question: {
                  text: loopResult.pendingQuestion.question,
                  options: loopResult.pendingQuestion.options,
                  ...(loopResult.pendingQuestion.topic
                    ? { topic: loopResult.pendingQuestion.topic }
                    : {}),
                },
              }
            : {}),
          ...(actionChips.length > 0 ? { actionChips } : {}),
        }
      : undefined;

  const assistantMessageId = options?.assistantMessageId ?? crypto.randomUUID();
  const [persistence, financeSummary, pendingProposals] = await Promise.all([
    saveOrDeferTurnMessages({
      prisma: prepared.prisma,
      userContent: prepared.cleanInput,
      assistantContent: replyText,
      assistantMessageId,
      assistantMetadata,
      deferPersistence: options?.deferPersistence,
    }),
    !options?.deferPersistence &&
    (loopResult.mutatedDomains ?? []).includes("finance")
      ? getFinanceSummary(prepared.proposalClient)
      : Promise.resolve(undefined),
    !options?.deferPersistence &&
    (loopResult.createdProposals.length > 0 ||
      loopResult.verifiedApprovalExecuted)
      ? listPendingProposals(prepared.proposalClient).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  return {
    reply: replyText,
    assistantMessageId: persistence.assistantMessageId,
    provider: loopResult.provider,
    model: loopResult.model,
    latencyMs: loopResult.latencyMs,
    retrievedMemories: prepared.retrievedMemories,
    executedTools: loopResult.executedTools,
    createdProposals: loopResult.createdProposals,
    ...(actionChips.length > 0 ? { actionChips } : {}),
    ...(pendingProposals ? { pendingProposals } : {}),
    pendingQuestion: loopResult.pendingQuestion
      ? {
          ...loopResult.pendingQuestion,
          messageId: persistence.assistantMessageId,
        }
      : null,
    mutatedDomains: loopResult.mutatedDomains ?? [],
    ...(financeSummary ? { financeSummary } : {}),
    ...(persistence.persistTurnFn
      ? { persistTurnFn: persistence.persistTurnFn }
      : {}),
  };
}

/**
 * Streams a chat submission over token/tool/graph hooks without blocking on fact extraction.
 * Returns metadata needed for Next.js `after()` to run deferred fact extraction cleanly.
 */
export async function streamChatSubmission(
  userText: string,
  streamHooks: ToolLoopStreamHooks,
  options?: ChatSubmissionOptions,
): Promise<{
  response: ChatCompletionResponse;
  cleanInput: string;
  retrievedMemories: MemoryChunk[];
  shouldExtractFacts: boolean;
}> {
  const prepared = await prepareChatTurn(userText, options);
  if (prepared.kind === "intercepted") {
    if (prepared.response.reply) {
      streamHooks.onToken?.(prepared.response.reply);
    }
    return {
      response: prepared.response,
      cleanInput: prepared.cleanInput,
      retrievedMemories: [],
      shouldExtractFacts: false,
    };
  }

  if (prepared.kind === "auto_ready") {
    const mergedHooks: GraphStreamHooks = {
      ...streamHooks,
      ...options?.streamHooks,
    };
    const persisted = await runAutoModeTurn(prepared, mergedHooks, options);
    return {
      response: {
        ...persisted,
        extractedFacts: [],
      },
      cleanInput: prepared.cleanInput,
      retrievedMemories: [],
      shouldExtractFacts: !options?.skipFactExtraction,
    };
  }

  const loopResult = await executeToolLoop(prepared.outboundMessages, {
    tier: prepared.tier,
    channel: options?.channel ?? (options?.voiceMode ? "voice" : "web"),
    resolvedKeys: prepared.resolvedKeys,
    firecrawlApiKey: prepared.firecrawlApiKey,
    signal: options?.signal,
    hasUserAnswer: true,
    prisma: prepared.proposalClient,
    completionFn: options?.completionFn,
    streamCompletionFn: options?.streamCompletionFn,
    streamHooks,
    definedHabitNames: prepared.definedHabitNames,
  });

  const persisted = await persistTurnOutcome(prepared, loopResult, options);

  return {
    response: {
      ...persisted,
      extractedFacts: [],
    },
    cleanInput: prepared.cleanInput,
    retrievedMemories: prepared.retrievedMemories,
    shouldExtractFacts: !options?.skipFactExtraction,
  };
}

/**
 * Sends a chat message through the JARVIS brain pipeline (non-streaming).
 */
export async function handleTestChatSubmission(
  userText: string,
  options?: ChatSubmissionOptions,
): Promise<ChatCompletionResponse> {
  const prepared = await prepareChatTurn(userText, options);
  if (prepared.kind === "intercepted") {
    return prepared.response;
  }

  if (prepared.kind === "auto_ready") {
    const persisted = await runAutoModeTurn(
      prepared,
      options?.streamHooks,
      options,
    );
    const extractedFacts = options?.skipFactExtraction
      ? []
      : await runDeferredFactExtraction(
          prepared.cleanInput,
          persisted.reply,
          [],
          options?.extractFactsFn,
        );

    return {
      ...persisted,
      extractedFacts,
    };
  }

  const loopResult = await executeToolLoop(prepared.outboundMessages, {
    tier: prepared.tier,
    channel: options?.channel ?? (options?.voiceMode ? "voice" : "web"),
    resolvedKeys: prepared.resolvedKeys,
    firecrawlApiKey: prepared.firecrawlApiKey,
    signal: options?.signal,
    hasUserAnswer: true,
    prisma: prepared.proposalClient,
    completionFn: options?.completionFn,
    ...(options?.streamCompletionFn
      ? { streamCompletionFn: options.streamCompletionFn }
      : {}),
    ...(options?.streamHooks ? { streamHooks: options.streamHooks } : {}),
    definedHabitNames: prepared.definedHabitNames,
  });

  const persisted = await persistTurnOutcome(prepared, loopResult, options);

  const extractedFacts = options?.skipFactExtraction
    ? []
    : await runDeferredFactExtraction(
        prepared.cleanInput,
        persisted.reply,
        prepared.retrievedMemories,
        options?.extractFactsFn,
      );

  return {
    ...persisted,
    extractedFacts,
  };
}
