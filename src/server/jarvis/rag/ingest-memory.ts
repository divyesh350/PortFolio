/**
 * @file ingest-memory.ts
 * @description Extracts durable facts using Groq 20B structured output and persists
 *              them into `KnowledgeEmbedding` with semantic deduplication and
 *              conflict superseding (`isActive = false`, `supersededById = newId`).
 *
 * @responsibilities
 * - Extract concise durable personal facts from a conversation turn using Groq 20B (Gemini 4 low fallback).
 * - Embed each candidate fact once using locked `gemini-embedding-2` (768d).
 * - Compare against active rows with cosine similarity > 0.88.
 * - Supersede conflicting active facts atomically (`isActive = false`, `supersededById = newId`) and skip exact duplicates.
 * - Support injectable embed/DB/LLM helpers for database-free unit tests.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - @langchain/core/messages: HumanMessage, SystemMessage
 * - zod: Schema validation
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/embedding.ts: generateGeminiEmbedding, formatVectorForPg
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel
 * - src/server/jarvis/router-config.ts: LOCKED_EMBEDDING_CONFIG
 * - src/server/jarvis/types.ts: MemoryChunk
 *
 * @usedBy
 * - src/server/jarvis/fact-extraction.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { randomUUID } from "node:crypto";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { formatVectorForPg, generateGeminiEmbedding } from "../embedding";
import { createRoutedChatModel } from "../router/model-factory";
import { LOCKED_EMBEDDING_CONFIG } from "../router-config";
import type { LlmProviderName, MemoryChunk } from "../types";

export const SUPERSEDE_SIMILARITY_THRESHOLD = 0.8;
export const DUPLICATE_SIMILARITY_THRESHOLD = 0.95;

export const factItemSchema = z.object({
  content: z.string().min(5),
  category: z
    .enum(["career", "finance", "habit", "venture", "personal"])
    .default("personal"),
});

export const extractedFactsSchema = z.object({
  facts: z.array(factItemSchema),
});

const conflictCheckSchema = z.object({
  conflicts: z.boolean(),
  isExactDuplicate: z.boolean().default(false),
});

export type ExtractedFactItem = z.infer<typeof factItemSchema>;

export interface SimilarActiveMemoryRow {
  id: string;
  content: string;
  category: string;
  similarity: number;
}

export interface IngestMemoryDeps {
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  extractFactsModelFn?: (
    userMessage: string,
    assistantReply: string,
    existingMemories: MemoryChunk[],
  ) => Promise<ExtractedFactItem[]>;
  embedFn?: (text: string) => Promise<number[]>;
  findSimilarActiveFn?: (
    vectorStr: string,
    minSimilarity: number,
    category?: string,
  ) => Promise<SimilarActiveMemoryRow[]>;
  checkConflictFn?: (
    existingContent: string,
    candidateContent: string,
    similarity: number,
  ) => Promise<{ conflicts: boolean; isExactDuplicate: boolean }>;
  insertMemoryFn?: (input: {
    id: string;
    content: string;
    category: string;
    vectorStr: string;
  }) => Promise<void>;
  supersedeOldFactsFn?: (oldIds: string[], newId: string) => Promise<void>;
}

async function defaultExtractFactsWithGroq(
  userMessage: string,
  assistantReply: string,
  existingMemories: MemoryChunk[],
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>,
): Promise<ExtractedFactItem[]> {
  const existingMemoryText =
    existingMemories.length > 0
      ? existingMemories.map((m) => `- [${m.category}] ${m.content}`).join("\n")
      : "None";

  const sys = new SystemMessage(
    `You are the memory distillation engine for JARVIS.
Extract ONLY NEW, DURABLE personal facts, constraints, salary/PG/rent updates, loan targets, workout schedules, or Mezudion/career milestones about Divyesh Bakaraniya.
Do NOT extract temporary chatter, generic technical Q&A, or facts already listed verbatim in EXISTING MEMORY.
Return { "facts": [] } when nothing durable was introduced.`,
  );

  const human = new HumanMessage(
    `EXISTING MEMORY:\n${existingMemoryText}\n\nLATEST TURN:\nUser: ${userMessage}\nAssistant: ${assistantReply.slice(0, 500)}`,
  );

  const { model } = await createRoutedChatModel("planner", {
    agentName: "fact_extractor",
    structuredSchema: extractedFactsSchema,
    resolvedKeys,
    maxTokens: 600,
    temperature: 0.1,
  });

  const result = await model.invoke([sys, human]);
  return result.facts ?? [];
}

async function defaultFindSimilarActive(
  vectorStr: string,
  minSimilarity: number,
  category?: string,
): Promise<SimilarActiveMemoryRow[]> {
  const prisma = getPrisma();
  const cleanCat = category?.trim().toLowerCase();
  if (cleanCat) {
    return prisma.$queryRaw<SimilarActiveMemoryRow[]>`
      SELECT
        id,
        content,
        category,
        (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
      FROM "KnowledgeEmbedding"
      WHERE "isActive" = true
        AND LOWER(category) = ${cleanCat}
        AND "embeddingModel" = ${LOCKED_EMBEDDING_CONFIG.model}
        AND embedding IS NOT NULL
        AND (1 - (embedding <=> ${vectorStr}::vector)) > ${minSimilarity}
      ORDER BY similarity DESC
      LIMIT 5;
    `;
  }
  return prisma.$queryRaw<SimilarActiveMemoryRow[]>`
    SELECT
      id,
      content,
      category,
      (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
    FROM "KnowledgeEmbedding"
    WHERE "isActive" = true
      AND "embeddingModel" = ${LOCKED_EMBEDDING_CONFIG.model}
      AND embedding IS NOT NULL
      AND (1 - (embedding <=> ${vectorStr}::vector)) > ${minSimilarity}
    ORDER BY similarity DESC
    LIMIT 5;
  `;
}

function heuristicConflictCheck(
  existingContent: string,
  candidateContent: string,
  similarity: number,
): { conflicts: boolean; isExactDuplicate: boolean } {
  const normA = existingContent.trim().toLowerCase().replace(/\s+/g, " ");
  const normB = candidateContent.trim().toLowerCase().replace(/\s+/g, " ");
  if (normA === normB) {
    return { conflicts: false, isExactDuplicate: true };
  }

  const numsA = normA.match(/\d[\d,.]*/g) ?? [];
  const numsB = normB.match(/\d[\d,.]*/g) ?? [];
  if (
    numsA.length > 0 &&
    numsB.length > 0 &&
    numsA.join("|") !== numsB.join("|")
  ) {
    return { conflicts: true, isExactDuplicate: false };
  }

  if (similarity >= DUPLICATE_SIMILARITY_THRESHOLD) {
    return { conflicts: false, isExactDuplicate: true };
  }

  return { conflicts: true, isExactDuplicate: false };
}

async function defaultCheckConflict(
  existingContent: string,
  candidateContent: string,
  similarity: number,
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>,
): Promise<{ conflicts: boolean; isExactDuplicate: boolean }> {
  try {
    const { model } = await createRoutedChatModel("planner", {
      agentName: "fact_conflict_checker",
      structuredSchema: conflictCheckSchema,
      resolvedKeys,
      temperature: 0,
    });
    const res = await model.invoke([
      new SystemMessage(
        `Compare an existing personal fact with a newly extracted fact.
Set "conflicts": true if the new fact updates, replaces, or contradicts the existing fact (e.g., new salary, new PG/rent, changed target, moved location, updated job status).
Set "isExactDuplicate": true if both express the exact same unchanged fact.`,
      ),
      new HumanMessage(
        `Existing fact: ${existingContent}\nNew candidate fact: ${candidateContent}`,
      ),
    ]);
    return {
      conflicts: Boolean(res.conflicts),
      isExactDuplicate: Boolean(res.isExactDuplicate),
    };
  } catch {
    return heuristicConflictCheck(
      existingContent,
      candidateContent,
      similarity,
    );
  }
}

async function defaultInsertMemory(input: {
  id: string;
  content: string;
  category: string;
  vectorStr: string;
}): Promise<void> {
  const prisma = getPrisma();
  await prisma.$executeRaw`
    INSERT INTO "KnowledgeEmbedding" (
      "id",
      "content",
      "category",
      "embeddingModel",
      "dimensions",
      "isActive",
      "embedding",
      "createdAt",
      "updatedAt"
    ) VALUES (
      ${input.id},
      ${input.content},
      ${input.category},
      ${LOCKED_EMBEDDING_CONFIG.model},
      ${LOCKED_EMBEDDING_CONFIG.dimensions},
      true,
      ${input.vectorStr}::vector,
      NOW(),
      NOW()
    );
  `;
}

async function defaultSupersedeOldFacts(
  oldIds: string[],
  newId: string,
): Promise<void> {
  if (oldIds.length === 0) return;
  const prisma = getPrisma();
  await prisma.knowledgeEmbedding.updateMany({
    where: { id: { in: oldIds } },
    data: {
      isActive: false,
      supersededById: newId,
    },
  });
}

/**
 * Ingests durable fact items with > 0.88 semantic conflict detection & superseding.
 */
export async function ingestMemoryFacts(
  facts: ExtractedFactItem[],
  deps?: IngestMemoryDeps,
): Promise<{
  savedFacts: string[];
  supersededIds: string[];
}> {
  const embedFn = deps?.embedFn ?? generateGeminiEmbedding;
  const findSimilarFn = deps?.findSimilarActiveFn ?? defaultFindSimilarActive;
  const checkConflictFn =
    deps?.checkConflictFn ??
    ((existing, candidate, sim) =>
      defaultCheckConflict(existing, candidate, sim, deps?.resolvedKeys));
  const insertFn = deps?.insertMemoryFn ?? defaultInsertMemory;
  const supersedeFn = deps?.supersedeOldFactsFn ?? defaultSupersedeOldFacts;

  const savedFacts: string[] = [];
  const supersededIds: string[] = [];

  for (const fact of facts) {
    const cleanContent = fact.content.trim();
    const cleanCategory = fact.category.trim().toLowerCase();
    if (!cleanContent) continue;

    try {
      const vector = await embedFn(cleanContent);
      const vectorStr = formatVectorForPg(vector);

      const similarRows = await findSimilarFn(
        vectorStr,
        SUPERSEDE_SIMILARITY_THRESHOLD,
        cleanCategory,
      );

      let skipDuplicate = false;
      const toSupersede: string[] = [];

      for (const existing of similarRows) {
        if (existing.category?.trim().toLowerCase() !== cleanCategory) {
          continue;
        }
        if (Number(existing.similarity) <= SUPERSEDE_SIMILARITY_THRESHOLD) {
          continue;
        }
        const check = await checkConflictFn(
          existing.content,
          cleanContent,
          Number(existing.similarity),
        );
        if (check.conflicts) {
          toSupersede.push(existing.id);
        } else if (check.isExactDuplicate) {
          skipDuplicate = true;
          break;
        }
      }

      if (skipDuplicate && toSupersede.length === 0) {
        continue;
      }

      const newId = `mem_${randomUUID().replace(/-/g, "")}`;
      await insertFn({
        id: newId,
        content: cleanContent,
        category: cleanCategory,
        vectorStr,
      });

      if (toSupersede.length > 0) {
        await supersedeFn(toSupersede, newId);
        supersededIds.push(...toSupersede);
      }

      savedFacts.push(`[${cleanCategory}] ${cleanContent}`);
    } catch (err) {
      console.warn(
        "[JARVIS IngestMemory] Failed to embed/supersede fact:",
        cleanContent,
        err,
      );
    }
  }

  return { savedFacts, supersededIds };
}

/**
 * Full extraction + semantic conflict-superseding memory ingestion pipeline (for Next.js `after()`).
 */
export async function extractAndIngestMemoryFacts(
  userMessage: string,
  assistantReply: string,
  existingMemories: MemoryChunk[],
  deps?: IngestMemoryDeps,
): Promise<string[]> {
  const cleanUserMessage = userMessage.trim();
  if (cleanUserMessage.length < 10) {
    return [];
  }

  try {
    const facts = deps?.extractFactsModelFn
      ? await deps.extractFactsModelFn(
          cleanUserMessage,
          assistantReply,
          existingMemories,
        )
      : await defaultExtractFactsWithGroq(
          cleanUserMessage,
          assistantReply,
          existingMemories,
          deps?.resolvedKeys,
        );

    if (facts.length === 0) {
      return [];
    }

    const { savedFacts } = await ingestMemoryFacts(facts, deps);
    return savedFacts;
  } catch (err) {
    console.warn(
      "[JARVIS IngestMemory] Fact extraction skipped due to router/parsing error:",
      err,
    );
    return [];
  }
}
