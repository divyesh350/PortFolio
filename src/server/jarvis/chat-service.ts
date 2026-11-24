/**
 * @file chat-service.ts
 * @description Orchestrates the test chat pipeline: retrieves active persona,
 *              fetches top-5 semantic memories, trims message history to 10 rows,
 *              dispatches to reasoning LLM tier, and executes inline fact extraction.
 *
 * @responsibilities
 * - Retrieve active persona system prompt as stable prefix.
 * - Retrieve top 5 semantic memory chunks for user query.
 * - Assemble prompt with last 10 JarvisMessage history records.
 * - Save user and assistant messages to database.
 * - Execute inline fact extraction before returning.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/fact-extraction.ts: Inline memory extraction
 * - src/server/jarvis/llm-router.ts: Reasoning tier execution
 * - src/server/jarvis/memory-repository.ts: Cosine similarity retrieval
 * - src/server/jarvis/persona-repository.ts: Active persona accessor
 * - src/server/jarvis/types.ts: Type contracts
 *
 * @usedBy
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { extractAndSaveFactsInline } from "./fact-extraction";
import { searchSimilarMemory } from "./memory-repository";
import { getActivePersona } from "./persona-repository";
import {
  executeToolLoop,
  type ExecutedToolRecord,
} from "./tool-orchestrator";
import type { LlmMessage, MemoryChunk } from "./types";

export interface ChatMessageRecord {
  id: string;
  role: string;
  content: string;
  createdAt: Date;
}

export interface ChatCompletionResponse {
  reply: string;
  provider: string;
  model: string;
  latencyMs: number;
  extractedFacts: string[];
  retrievedMemories: MemoryChunk[];
  executedTools?: ExecutedToolRecord[];
}

/**
 * Retrieves the last n chat messages for the test interface.
 */
export async function getRecentChatMessages(
  limit = 10,
): Promise<ChatMessageRecord[]> {
  const prisma = getPrisma();
  const messages = await prisma.jarvisMessage.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return messages.reverse();
}

/**
 * Clears chat history for testing purposes.
 */
export async function clearChatMessages(): Promise<void> {
  const prisma = getPrisma();
  await prisma.jarvisMessage.deleteMany({});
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

  // 1. Get active persona configuration
  const activePersona = await getActivePersona();

  // 2. Fetch top 5 semantically relevant memory chunks
  let retrievedMemories: MemoryChunk[] = [];
  try {
    retrievedMemories = await searchSimilarMemory(cleanInput, 5);
  } catch (err) {
    console.warn(
      "[JARVIS ChatService] Semantic memory retrieval failed, proceeding with empty memories:",
      err,
    );
  }

  // 3. Fetch last 10 messages from history
  const recentHistory = await prisma.jarvisMessage.findMany({
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  const orderedHistory = recentHistory.reverse();

  // 4. Construct prompt messages:
  // Stable prefix system prompt (enables Gemini context caching)
  const outboundMessages: LlmMessage[] = [
    {
      role: "system",
      content: activePersona.systemPrompt,
    },
  ];

  // Prepend memory context if available
  if (retrievedMemories.length > 0) {
    const memoryContext = retrievedMemories
      .map((m) => `- [${m.category}] ${m.content}`)
      .join("\n");

    outboundMessages.push({
      role: "system",
      content: `[RELEVANT RETRIEVED KNOWLEDGE MEMORY]\n${memoryContext}`,
    });
  }

  // Add conversation history
  for (const hist of orderedHistory) {
    if (hist.role === "user" || hist.role === "assistant") {
      outboundMessages.push({
        role: hist.role as "user" | "assistant",
        content: hist.content,
      });
    }
  }

  // Add current user message
  outboundMessages.push({
    role: "user",
    content: cleanInput,
  });

  // 5. Execute reasoning tier completion with bounded 4-hop tool loop
  const loopResult = await executeToolLoop(outboundMessages);
  const replyText = loopResult.reply;

  // 6. Record user and assistant messages in database
  await prisma.jarvisMessage.createMany({
    data: [
      { role: "user", content: cleanInput },
      { role: "assistant", content: replyText },
    ],
  });

  // 7. Inline fact extraction before response returns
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
    provider: loopResult.provider,
    model: loopResult.model,
    latencyMs: loopResult.latencyMs,
    extractedFacts,
    retrievedMemories,
    executedTools: loopResult.executedTools,
  };
}
