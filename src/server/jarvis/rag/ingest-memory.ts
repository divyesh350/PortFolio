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
import {
  classifyMemoryItem,
  hasTypedStateHome,
  type MemoryKindValue,
} from "./memory-hygiene";

export const SUPERSEDE_SIMILARITY_THRESHOLD = 0.8;
export const DUPLICATE_SIMILARITY_THRESHOLD = 0.92;
export const COMPACTOR_AUTO_TRIGGER_CHUNKS = 20;
export const MEMORY_SINCE_COMPACTION_KEY = "jarvis:memory:since_compaction";

export const factItemSchema = z.object({
  content: z.string().min(5),
  category: z
    .enum(["career", "finance", "habit", "venture", "personal"])
    .default("personal"),
  kind: z.enum(["fact", "preference", "goal", "state"]).default("fact"),
  entityKey: z.string().trim().max(80).optional(),
  autoTitle: z.string().trim().max(80).optional(),
});

export const extractedFactsSchema = z.object({
  facts: z.array(factItemSchema),
});

const conflictCheckSchema = z.object({
  conflicts: z.boolean(),
  isExactDuplicate: z.boolean().default(false),
});

export type ExtractedFactItem = {
  content: string;
  category: "career" | "finance" | "habit" | "venture" | "personal";
  kind?: MemoryKindValue;
  entityKey?: string;
  autoTitle?: string;
  conflicts?: boolean;
  isExactDuplicate?: boolean;
};

export interface SimilarActiveMemoryRow {
  id: string;
  content: string;
  category: string;
  isPublic?: boolean;
  entityKey?: string | null;
  similarity: number;
}

export interface IngestMemoryDeps {
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  /** When true (default for chat extraction), transient `state` snapshots are dropped instead of stored. */
  dropTransientState?: boolean;
  isPublic?: boolean;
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
    isPublic?: boolean,
  ) => Promise<SimilarActiveMemoryRow[]>;
  findActiveByEntityKeyFn?: (
    entityKey: string,
    isPublic?: boolean,
  ) => Promise<Array<{ id: string; content: string }>>;
  checkConflictFn?: (
    existingContent: string,
    candidateContent: string,
    similarity: number,
  ) => Promise<{ conflicts: boolean; isExactDuplicate: boolean }>;
  insertMemoryFn?: (input: {
    id: string;
    content: string;
    category: string;
    kind?: MemoryKindValue;
    expiresAt?: Date | null;
    entityKey?: string | null;
    autoTitle?: string;
    isPublic?: boolean;
    vectorStr: string;
  }) => Promise<void>;
  supersedeOldFactsFn?: (oldIds: string[], newId: string) => Promise<void>;
  onInsertedCountFn?: (insertedCount: number) => Promise<void>;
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
Extract ONLY NEW, DURABLE facts ("fact"), user rules/style ("preference"), or long-term targets ("goal") about the user.
STRICT HYGIENE RULES:
- NEVER extract ephemeral state snapshots (task counts, open vs done tasks, today's unlogged habits, pending approvals, remaining balances today). If something is transient status, omit it or mark kind="state".
- Set "kind" to "fact", "preference", or "goal".
- For goals/targets, set a stable slug "entityKey" (e.g., "goal:wealth-2030", "goal:monthly-income", "goal:loan-principal") and a crisp 2-6 word "autoTitle".
- Do NOT extract generic Q&A or facts already present in EXISTING MEMORY.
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
  isPublic = false,
): Promise<SimilarActiveMemoryRow[]> {
  const prisma = getPrisma();
  const cleanCat = category?.trim().toLowerCase();
  if (cleanCat) {
    return prisma.$queryRaw<SimilarActiveMemoryRow[]>`
      SELECT
        id,
        content,
        category,
        "isPublic",
        "entityKey",
        (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
      FROM "KnowledgeEmbedding"
      WHERE "isActive" = true
        AND "isPublic" = ${isPublic}
        AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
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
      "isPublic",
      "entityKey",
      (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
    FROM "KnowledgeEmbedding"
    WHERE "isActive" = true
      AND "isPublic" = ${isPublic}
      AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
      AND "embeddingModel" = ${LOCKED_EMBEDDING_CONFIG.model}
      AND embedding IS NOT NULL
      AND (1 - (embedding <=> ${vectorStr}::vector)) > ${minSimilarity}
    ORDER BY similarity DESC
    LIMIT 5;
  `;
}

async function defaultFindActiveByEntityKey(
  entityKey: string,
  isPublic = false,
): Promise<Array<{ id: string; content: string }>> {
  const prisma = getPrisma();
  return prisma.knowledgeEmbedding.findMany({
    where: {
      isActive: true,
      isPublic,
      entityKey,
    },
    select: {
      id: true,
      content: true,
    },
    take: 10,
  });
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
  kind?: MemoryKindValue;
  expiresAt?: Date | null;
  entityKey?: string | null;
  autoTitle?: string;
  isPublic?: boolean;
  vectorStr: string;
}): Promise<void> {
  const prisma = getPrisma();
  const kind = input.kind ?? "fact";
  const autoTitle = input.autoTitle ?? null;
  const entityKey = input.entityKey ?? null;
  const expiresAt = input.expiresAt ?? null;
  const isPublic = input.isPublic ?? false;

  await prisma.$executeRaw`
    INSERT INTO "KnowledgeEmbedding" (
      "id",
      "title",
      "autoTitle",
      "content",
      "category",
      "kind",
      "expiresAt",
      "entityKey",
      "isPublic",
      "embeddingModel",
      "dimensions",
      "isActive",
      "embedding",
      "createdAt",
      "updatedAt"
    ) VALUES (
      ${input.id},
      ${autoTitle},
      ${autoTitle},
      ${input.content},
      ${input.category},
      ${kind}::"MemoryKind",
      ${expiresAt},
      ${entityKey},
      ${isPublic},
      ${LOCKED_EMBEDDING_CONFIG.model},
      ${LOCKED_EMBEDDING_CONFIG.dimensions},
      true,
      ${input.vectorStr}::vector,
      NOW(),
      NOW()
    );
  `;
}

async function defaultTrackAndTriggerCompactor(
  insertedCount: number,
): Promise<void> {
  if (insertedCount <= 0) return;
  if (
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT)
  ) {
    return;
  }
  try {
    const { getUpstashRedisClient } = await import("../circuit-breaker");
    const redis = await getUpstashRedisClient();
    if (!redis) return;
    const totalSince = await redis.incrby(
      MEMORY_SINCE_COMPACTION_KEY,
      insertedCount,
    );
    if (totalSince >= COMPACTOR_AUTO_TRIGGER_CHUNKS) {
      await redis.set(MEMORY_SINCE_COMPACTION_KEY, 0).catch(() => {});
      const { dispatchJarvisJob } = await import("../jobs/execution-router");
      const { getIstDateKey } = await import("../usage-log");
      await dispatchJarvisJob("memory_compactor", {
        triggerSource: "ingest_threshold",
        istDate: getIstDateKey(),
      }).catch(() => {});
    }
  } catch {
    // Non-blocking compactor threshold check
  }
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
 * Ingests durable facts/preferences/goals with entityKey + cosine >= 0.92 deduplication
 * within `(category, isPublic)`, dropping transient `state` snapshots by default.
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
  const findByEntityKeyFn =
    deps?.findActiveByEntityKeyFn ??
    (deps?.insertMemoryFn ? undefined : defaultFindActiveByEntityKey);
  const checkConflictFn =
    deps?.checkConflictFn ??
    ((existing, candidate, sim) =>
      defaultCheckConflict(existing, candidate, sim, deps?.resolvedKeys));
  const insertFn = deps?.insertMemoryFn ?? defaultInsertMemory;
  const supersedeFn = deps?.supersedeOldFactsFn ?? defaultSupersedeOldFacts;
  const dropTransientState = deps?.dropTransientState ?? true;
  const targetIsPublic = deps?.isPublic ?? false;

  const savedFacts: string[] = [];
  const supersededIds: string[] = [];

  for (const fact of facts) {
    const cleanContent = fact.content.trim();
    const cleanCategory = fact.category.trim().toLowerCase();
    if (!cleanContent) continue;

    const hygiene = classifyMemoryItem(cleanContent, cleanCategory, {
      hintKind: fact.kind,
      explicitEntityKey: fact.entityKey,
      explicitTitle: fact.autoTitle,
    });

    if (
      (hygiene.kind === "state" || hasTypedStateHome(cleanContent)) &&
      dropTransientState
    ) {
      continue;
    }

    try {
      const vector = await embedFn(cleanContent);
      const vectorStr = formatVectorForPg(vector);

      const similarRows = await findSimilarFn(
        vectorStr,
        SUPERSEDE_SIMILARITY_THRESHOLD,
        cleanCategory,
        targetIsPublic,
      );

      let skipDuplicate = false;
      const toSupersedeSet = new Set<string>();

      if (hygiene.entityKey && findByEntityKeyFn) {
        const entityMatches = await findByEntityKeyFn(
          hygiene.entityKey,
          targetIsPublic,
        ).catch(() => []);
        for (const match of entityMatches) {
          if (
            match.content.trim().toLowerCase().replace(/\s+/g, " ") ===
            cleanContent.toLowerCase().replace(/\s+/g, " ")
          ) {
            skipDuplicate = true;
          } else {
            toSupersedeSet.add(match.id);
          }
        }
      }

      for (const existing of similarRows) {
        if (existing.category?.trim().toLowerCase() !== cleanCategory) {
          continue;
        }
        if (
          existing.isPublic !== undefined &&
          existing.isPublic !== targetIsPublic
        ) {
          continue;
        }
        const sim = Number(existing.similarity);
        if (sim <= SUPERSEDE_SIMILARITY_THRESHOLD) {
          continue;
        }
        if (
          hygiene.entityKey &&
          existing.entityKey === hygiene.entityKey &&
          existing.content.trim().toLowerCase() !== cleanContent.toLowerCase()
        ) {
          toSupersedeSet.add(existing.id);
          continue;
        }
        if (sim >= DUPLICATE_SIMILARITY_THRESHOLD) {
          const normExisting = existing.content
            .trim()
            .toLowerCase()
            .replace(/\s+/g, " ");
          const normCandidate = cleanContent.toLowerCase().replace(/\s+/g, " ");
          const numsExisting = normExisting.match(/\d[\d,.]*/g) ?? [];
          const numsCandidate = normCandidate.match(/\d[\d,.]*/g) ?? [];
          if (numsExisting.join("|") === numsCandidate.join("|")) {
            skipDuplicate = true;
            break;
          }
        }
        const check = await checkConflictFn(
          existing.content,
          cleanContent,
          sim,
        );
        if (check.conflicts) {
          toSupersedeSet.add(existing.id);
        } else if (check.isExactDuplicate) {
          skipDuplicate = true;
          break;
        }
      }

      const toSupersede = Array.from(toSupersedeSet);
      if (skipDuplicate && toSupersede.length === 0) {
        continue;
      }

      const newId = `mem_${randomUUID().replace(/-/g, "")}`;
      await insertFn({
        id: newId,
        content: cleanContent,
        category: cleanCategory,
        kind: hygiene.kind,
        expiresAt: hygiene.expiresAt,
        entityKey: hygiene.entityKey,
        autoTitle: hygiene.autoTitle,
        isPublic: targetIsPublic,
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

  if (savedFacts.length > 0) {
    if (deps?.onInsertedCountFn) {
      await deps.onInsertedCountFn(savedFacts.length);
    } else {
      await defaultTrackAndTriggerCompactor(savedFacts.length);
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
