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
import { extractAndSaveFactsInline } from "./fact-extraction";
import {
  getFinanceSummary,
  type FinanceSummaryData,
} from "./finance-repository";
import { searchSimilarMemory } from "./memory-repository";
import { formatINR } from "./money";
import { getActivePersona } from "./persona-repository";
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
  executeToolLoop,
  type ExecutedToolRecord,
  type PendingQuestionPrompt,
} from "./tool-orchestrator";
import type { LlmMessage, MemoryChunk } from "./types";

export interface ChatQuestionMetadata {
  text: string;
  options: string[];
  topic?: string;
  answeredAt?: string;
}

export interface ChatMessageMetadata {
  question?: ChatQuestionMetadata;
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
  pendingQuestion?: (PendingQuestionPrompt & { messageId: string }) | null;
  mutatedDomains?: MutatedDomain[];
  financeSummary?: FinanceSummaryData;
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
const EXPLICIT_APPROVE_WORD_RE = /^(approve|approved|confirm)[.!]*$/i;

const PENDING_QUEUE_CONTEXT_RE =
  /\b(awaiting|pending|queued for|for your|needs?|requires?|before)\s+approval\b|\bno\s+(pending\s+)?proposals?\b|\bnot\s+(yet\s+)?(approved|applied|executed|written|voided|reset)\b|\bnothing\s+(was\s+)?(written|approved|voided|reset|changed)\b/gi;

const APPROVAL_CLAIM_RE =
  /✅\s*(approved|done|confirmed|executed|voided|reset)|\b(i(?:'ve| have)|we(?:'ve| have))?\s*(approved|confirmed|executed)\s+(the\s+)?(proposal|request|payment|expense|reset|void|entry|entries|change)|\b(i(?:'ve| have)\s+)?(reset|voided)\s+(all\s+)?(your\s+)?(recorded\s+)?(loan\s+payments?|finance\s+entr(?:y|ies)|ledger)\b|\b(proposal|payment|expense|loan\s+payments?|entries?|ledger)\s+(has\s+been|have\s+been|was|were|is)\s+(approved|confirmed|executed|voided|reset)\b|^\s*(✅\s*)?(approved|confirmed)[.!:\s]/im;

/**
 * Returns true if the message is a bare affirmative ("yes", "approve", "approved", "confirm").
 */
export function isBareAffirmative(text: string): boolean {
  return BARE_AFFIRMATIVE_RE.test(text.trim());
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

function parseMessageMetadata(raw: unknown): ChatMessageMetadata | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!obj.question || typeof obj.question !== "object") {
    return null;
  }
  const q = obj.question as Record<string, unknown>;
  if (typeof q.text !== "string" || !Array.isArray(q.options)) {
    return null;
  }
  const options = q.options.filter((o): o is string => typeof o === "string");
  if (options.length === 0) return null;

  return {
    question: {
      text: q.text,
      options,
      topic: typeof q.topic === "string" ? q.topic : undefined,
      answeredAt: typeof q.answeredAt === "string" ? q.answeredAt : undefined,
    },
  };
}

/**
 * Formats stored profile state and pending proposals as system context.
 */
export async function buildProfileSystemContext(
  snapshot?: UserProfileSnapshot,
  client?: ProposalPrismaClient,
): Promise<{ content: string; profile: UserProfileSnapshot }> {
  const profile = snapshot ?? (await getUserProfileSnapshot(client));
  const [finance, pendingProposals] = await Promise.all([
    getFinanceSummary(client).catch(() => null),
    listPendingProposals(client).catch(() => []),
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
    const activePersona = await getActivePersona();
    const loopResult = await executeToolLoop(
      [
        { role: "system", content: activePersona.systemPrompt },
        { role: "system", content: profileContext },
        {
          role: "user",
          content:
            "This is the first time opening JARVIS with an empty profile. Ask me one concise onboarding question using askUser with 2 to 5 option labels so we can start saving my targets.",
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
  prisma?: ChatServicePrismaClient;
  completionFn?: Parameters<typeof executeToolLoop>[1] extends infer T
    ? T extends { completionFn?: infer C }
      ? C
      : never
    : never;
  getActivePersonaFn?: typeof getActivePersona;
  searchSimilarMemoryFn?: typeof searchSimilarMemory;
  extractFactsFn?: typeof extractAndSaveFactsInline;
  skipFactExtraction?: boolean;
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

/**
 * Sends a chat message through the JARVIS brain pipeline.
 */
export async function handleTestChatSubmission(
  userText: string,
  options?: ChatSubmissionOptions,
): Promise<ChatCompletionResponse> {
  const cleanInput = userText.trim();
  if (!cleanInput) {
    throw new Error("Message cannot be empty.");
  }

  const startTime = performance.now();
  const prisma =
    options?.prisma ?? (getPrisma() as unknown as ChatServicePrismaClient);
  const proposalClient = options?.prisma;

  // Check if the latest assistant message still has an unanswered askUser question BEFORE marking it answered
  const latestMsg = await prisma.jarvisMessage.findFirst({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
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

  // Shared approval intercept for Center and Telegram (skipped when replying to an open askUser question)
  if (!hasUnansweredAskUser && isBareAffirmative(cleanInput)) {
    const pendingProposals = await listPendingProposals(proposalClient);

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

      const financeSummary = mutatedDomains.includes("finance")
        ? await getFinanceSummary(proposalClient)
        : undefined;

      const replyText = resolution.ok
        ? buildApprovedProposalReply(
            resolution.message,
            financeSummary,
            resolution.updatedTotals ?? null,
            options?.voiceMode,
          )
        : resolution.message;

      await prisma.jarvisMessage.create({
        data: { role: "user", content: cleanInput },
      });
      const savedAssistant = await prisma.jarvisMessage.create({
        data: { role: "assistant", content: replyText },
      });

      return {
        reply: replyText,
        assistantMessageId: savedAssistant.id,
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
        pendingQuestion: null,
        mutatedDomains,
        ...(financeSummary ? { financeSummary } : {}),
      };
    }

    if (pendingProposals.length > 1) {
      const replyText = options?.voiceMode
        ? `You have ${pendingProposals.length} pending proposals, so I did not approve any automatically. Please confirm which one you want from the Approval Queue.`
        : `Multiple proposals are pending, so nothing was approved automatically:\n${pendingProposals
            .map((p, idx) => `${idx + 1}. ${p.summary}`)
            .join(
              "\n",
            )}\n\nUse the Approval Queue buttons or specify which proposal to execute.`;

      await prisma.jarvisMessage.create({
        data: { role: "user", content: cleanInput },
      });
      const savedAssistant = await prisma.jarvisMessage.create({
        data: { role: "assistant", content: replyText },
      });

      return {
        reply: replyText,
        assistantMessageId: savedAssistant.id,
        provider: "system",
        model: "proposal-gate",
        latencyMs: Math.round(performance.now() - startTime),
        extractedFacts: [],
        retrievedMemories: [],
        executedTools: [],
        createdProposals: [],
        pendingQuestion: null,
        mutatedDomains: [],
      };
    }

    if (EXPLICIT_APPROVE_WORD_RE.test(cleanInput)) {
      const replyText =
        "There are no pending proposals to approve right now. Nothing was changed in the ledger.";

      await prisma.jarvisMessage.create({
        data: { role: "user", content: cleanInput },
      });
      const savedAssistant = await prisma.jarvisMessage.create({
        data: { role: "assistant", content: replyText },
      });

      return {
        reply: replyText,
        assistantMessageId: savedAssistant.id,
        provider: "system",
        model: "proposal-gate",
        latencyMs: Math.round(performance.now() - startTime),
        extractedFacts: [],
        retrievedMemories: [],
        executedTools: [],
        createdProposals: [],
        pendingQuestion: null,
        mutatedDomains: [],
      };
    }
  }

  const getPersonaFn = options?.getActivePersonaFn ?? getActivePersona;
  const searchMemoryFn = options?.searchSimilarMemoryFn ?? searchSimilarMemory;

  // 1. Get active persona + live profile context + top-5 memories + recent history
  const [activePersona, profileInfo, retrievedMemories, recentHistory] =
    await Promise.all([
      getPersonaFn(),
      buildProfileSystemContext(undefined, proposalClient),
      searchMemoryFn(cleanInput, 5).catch((err) => {
        console.warn(
          "[JARVIS ChatService] Semantic memory retrieval failed:",
          err,
        );
        return [] as MemoryChunk[];
      }),
      prisma.jarvisMessage.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
      }),
    ]);

  const orderedHistory = recentHistory.reverse();

  // 2. Construct prompt messages with stable system prefix
  const outboundMessages: LlmMessage[] = [
    {
      role: "system",
      content: activePersona.systemPrompt,
    },
    {
      role: "system",
      content: profileInfo.content,
    },
  ];

  if (options?.voiceMode) {
    outboundMessages.push({
      role: "system",
      content:
        "[VOICE MODE] You are speaking aloud on a live voice call. Respond conversationally in at most 3 to 4 crisp spoken sentences. Never use raw markdown, bullet lists, tables, code blocks, or emojis.",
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
    content: cleanInput,
  });

  // 3. Execute reasoning tier completion with bounded 4-hop tool loop
  const loopResult = await executeToolLoop(outboundMessages, {
    hasUserAnswer: true,
    prisma: proposalClient,
    completionFn: options?.completionFn,
    definedHabitNames: profileInfo.profile.habits.map((h) => h.name),
  });
  const replyText = guardUnverifiedApprovalReply(
    loopResult.reply,
    loopResult.verifiedApprovalExecuted,
  );

  // 4. Persist user message, then assistant message sequentially for deterministic ordering
  await prisma.jarvisMessage.create({
    data: { role: "user", content: cleanInput },
  });

  const assistantMetadata = loopResult.pendingQuestion
    ? {
        question: {
          text: loopResult.pendingQuestion.question,
          options: loopResult.pendingQuestion.options,
          ...(loopResult.pendingQuestion.topic
            ? { topic: loopResult.pendingQuestion.topic }
            : {}),
        },
      }
    : undefined;

  const savedAssistant = await prisma.jarvisMessage.create({
    data: {
      role: "assistant",
      content: replyText,
      ...(assistantMetadata ? { metadata: assistantMetadata } : {}),
    },
  });

  const mutatedDomains = loopResult.mutatedDomains ?? [];
  const financeSummary = mutatedDomains.includes("finance")
    ? await getFinanceSummary(proposalClient)
    : undefined;

  // 5. Inline fact extraction before returning
  let extractedFacts: string[] = [];
  if (!options?.skipFactExtraction) {
    const extractFn = options?.extractFactsFn ?? extractAndSaveFactsInline;
    try {
      extractedFacts = await extractFn(
        cleanInput,
        replyText,
        retrievedMemories,
      );
    } catch (err) {
      console.warn("[JARVIS ChatService] Inline fact extraction error:", err);
    }
  }

  return {
    reply: replyText,
    assistantMessageId: savedAssistant.id,
    provider: loopResult.provider,
    model: loopResult.model,
    latencyMs: loopResult.latencyMs,
    extractedFacts,
    retrievedMemories,
    executedTools: loopResult.executedTools,
    createdProposals: loopResult.createdProposals,
    pendingQuestion: loopResult.pendingQuestion
      ? {
          ...loopResult.pendingQuestion,
          messageId: savedAssistant.id,
        }
      : null,
    mutatedDomains,
    ...(financeSummary ? { financeSummary } : {}),
  };
}
