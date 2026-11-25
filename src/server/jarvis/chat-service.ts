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
import { getFinanceSummary } from "./finance-repository";
import { searchSimilarMemory } from "./memory-repository";
import { formatINR } from "./money";
import { getActivePersona } from "./persona-repository";
import {
  getUserProfileSnapshot,
  type UserProfileSnapshot,
} from "./profile-repository";
import {
  type JarvisProposalRecord,
  listPendingProposals,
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
): Promise<{ content: string; profile: UserProfileSnapshot }> {
  const profile = snapshot ?? (await getUserProfileSnapshot());
  const [finance, pendingProposals] = await Promise.all([
    getFinanceSummary().catch(() => null),
    listPendingProposals().catch(() => []),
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
      : "- NONE STORED (no gym or study schedule blocks defined yet)";

  const loanLine =
    finance &&
    finance.loan.isConfigured &&
    finance.loan.totalPrincipalRupees !== null
      ? `Principal ${formatINR(finance.loan.totalPrincipalRupees)}, Paid ${formatINR(finance.loan.totalPaidRupees)}, Remaining ${formatINR(finance.loan.remainingBalanceRupees ?? 0)}`
      : "UNSET (no loan principal saved)";

  const proposalsText =
    pendingProposals.length > 0
      ? pendingProposals.map((p) => `- [${p.kind}] ${p.summary}`).join("\n")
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
- \`logExpense\` and \`logLoanPayment\` only queue proposals; always quote the exact rupee amount the user gave.`;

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
export async function markQuestionMessageAnswered(id: string): Promise<void> {
  const prisma = getPrisma();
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

/**
 * Sends a chat message through the JARVIS brain pipeline.
 */
export async function handleTestChatSubmission(
  userText: string,
): Promise<ChatCompletionResponse> {
  const cleanInput = userText.trim();
  if (!cleanInput) {
    throw new Error("Message cannot be empty.");
  }

  const prisma = getPrisma();

  // Mark any previously open question message as answered
  const latestMsg = await prisma.jarvisMessage.findFirst({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (latestMsg && latestMsg.role === "assistant") {
    const latestMeta = parseMessageMetadata(latestMsg.metadata);
    if (latestMeta?.question && !latestMeta.question.answeredAt) {
      await markQuestionMessageAnswered(latestMsg.id);
    }
  }

  // 1. Get active persona + live profile context + top-5 memories + recent history
  const [activePersona, profileInfo, retrievedMemories, recentHistory] =
    await Promise.all([
      getActivePersona(),
      buildProfileSystemContext(),
      searchSimilarMemory(cleanInput, 5).catch((err) => {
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
    definedHabitNames: profileInfo.profile.habits.map((h) => h.name),
  });
  const replyText = loopResult.reply;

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

  // 5. Inline fact extraction before returning
  let extractedFacts: string[] = [];
  try {
    extractedFacts = await extractAndSaveFactsInline(
      cleanInput,
      replyText,
      retrievedMemories,
    );
  } catch (err) {
    console.warn("[JARVIS ChatService] Inline fact extraction error:", err);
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
  };
}
