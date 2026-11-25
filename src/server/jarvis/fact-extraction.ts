/**
 * @file fact-extraction.ts
 * @description Deferred fact extraction entrypoint delegating to `rag/ingest-memory.ts`
 *              so durable personal facts supersede conflicting memories via `supersededById`.
 *
 * @responsibilities
 * - Distill durable statements from user-assistant conversation turns using Groq 20B structured output.
 * - Supersede conflicting active memories (`similarity > 0.88`) instead of inserting blind duplicates.
 * - Return list of persisted fact strings for telemetry/UI feedback.
 *
 * @dependencies
 * - src/server/jarvis/rag/ingest-memory.ts: extractAndIngestMemoryFacts
 * - src/server/jarvis/types.ts: MemoryChunk interface
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  extractAndIngestMemoryFacts,
  type IngestMemoryDeps,
} from "./rag/ingest-memory";
import type { MemoryChunk } from "./types";

/**
 * Extracts and persists new durable personal facts from a chat exchange,
 * marking conflicting prior active facts (`> 0.88` cosine similarity) inactive via `supersededById`.
 */
export async function extractAndSaveFactsInline(
  userMessage: string,
  assistantReply: string,
  existingMemories: MemoryChunk[],
  deps?: IngestMemoryDeps,
): Promise<string[]> {
  return extractAndIngestMemoryFacts(
    userMessage,
    assistantReply,
    existingMemories,
    deps,
  );
}
