/**
 * @file memory-repository.ts
 * @description Data access layer for JARVIS knowledge memory and vector embeddings.
 *              Executes pgvector cosine distance similarity retrieval via Prisma $queryRaw
 *              and provides safe CRUD operations with re-embedding checks.
 *
 * @responsibilities
 * - Retrieve top-k semantically relevant memories via pgvector cosine distance (<=>).
 * - Enforce model isolation (filtering strictly by gemini-embedding-2).
 * - Guarantee zero drift: re-embed before saving new or updated content; fail safely on error.
 * - Soft-delete memory items to maintain historic integrity.
 *
 * @dependencies
 * - node:crypto: UUID generation
 * - src/server/db/prisma.ts: Prisma client accessor
 * - src/server/jarvis/embedding.ts: Gemini embedding generator & pgvector formatter
 * - src/server/jarvis/types.ts: MemoryChunk contract
 *
 * @usedBy
 * - src/server/jarvis/fact-extraction.ts
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { getPrisma } from "@/server/db/prisma";
import { formatVectorForPg, generateGeminiEmbedding } from "./embedding";
import { classifyMemoryItem, type MemoryKindValue } from "./rag/memory-hygiene";
import type { MemoryChunk } from "./types";

export interface KnowledgeMemoryItem {
  id: string;
  title?: string | null;
  autoTitle?: string | null;
  content: string;
  category: string;
  kind?: MemoryKindValue;
  expiresAt?: Date | null;
  entityKey?: string | null;
  isPublic?: boolean;
  embeddingModel: string;
  dimensions: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Retrieves the top-k most semantically similar active memory items for a query string.
 * Cosine distance operator (<=>): smaller distance indicates higher similarity.
 *
 * @param queryText - Search query or user prompt
 * @param limit - Maximum items to retrieve (default 5)
 * @returns Top matching memory chunks ordered by similarity
 */
export async function searchSimilarMemory(
  queryText: string,
  limit = 5,
): Promise<MemoryChunk[]> {
  const trimmed = queryText.trim();
  if (!trimmed) {
    return [];
  }

  // 1. Generate query embedding
  const queryVector = await generateGeminiEmbedding(trimmed);
  const vectorStr = formatVectorForPg(queryVector);

  const prisma = getPrisma();

  // 2. Query pgvector using cosine distance (<=>)
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      content: string;
      category: string;
      isActive: boolean;
      createdAt: Date;
      updatedAt: Date;
      distance: number;
    }>
  >`
    SELECT
      id,
      content,
      category,
      "isActive",
      "createdAt",
      "updatedAt",
      (embedding <=> ${vectorStr}::vector) AS distance
    FROM "KnowledgeEmbedding"
    WHERE "isActive" = true
      AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
      AND "embeddingModel" = 'gemini-embedding-2'
      AND embedding IS NOT NULL
    ORDER BY distance ASC
    LIMIT ${limit};
  `;

  return rows.map((r) => ({
    id: r.id,
    content: r.content,
    category: r.category,
    distance: Number(r.distance),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

/**
 * Lists memories for inspection and management in the admin UI.
 */
export async function listMemoryEntries(options?: {
  search?: string;
  category?: string;
  includeInactive?: boolean;
}): Promise<KnowledgeMemoryItem[]> {
  const prisma = getPrisma();
  const where: Prisma.KnowledgeEmbeddingWhereInput = {};

  if (!options?.includeInactive) {
    where.isActive = true;
    where.OR = [{ expiresAt: null }, { expiresAt: { gt: new Date() } }];
  }

  if (options?.category && options.category !== "all") {
    where.category = options.category;
  }

  if (options?.search?.trim()) {
    where.content = {
      contains: options.search.trim(),
      mode: "insensitive",
    };
  }

  const items = await prisma.knowledgeEmbedding.findMany({
    where,
    select: {
      id: true,
      title: true,
      autoTitle: true,
      content: true,
      category: true,
      kind: true,
      expiresAt: true,
      entityKey: true,
      isPublic: true,
      embeddingModel: true,
      dimensions: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return items;
}

/**
 * Adds a new knowledge memory entry.
 * Generates the vector embedding first; if embedding fails, nothing is written.
 */
export async function addMemoryEntry(
  content: string,
  category: string,
): Promise<{ id: string; content: string; category: string }> {
  const cleanContent = content.trim();
  const cleanCategory = category.trim().toLowerCase();

  if (!cleanContent) {
    throw new Error("Memory content cannot be empty.");
  }
  if (!cleanCategory) {
    throw new Error("Memory category cannot be empty.");
  }

  // 1. Generate embedding first (fails safely before DB write)
  const vector = await generateGeminiEmbedding(cleanContent);
  const vectorStr = formatVectorForPg(vector);
  const id = `mem_${randomUUID().replace(/-/g, "")}`;
  const hygiene = classifyMemoryItem(cleanContent, cleanCategory);

  const prisma = getPrisma();

  // 2. Insert into database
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
      "embeddingModel",
      "dimensions",
      "isActive",
      "embedding",
      "createdAt",
      "updatedAt"
    ) VALUES (
      ${id},
      ${hygiene.autoTitle},
      ${hygiene.autoTitle},
      ${cleanContent},
      ${cleanCategory},
      ${hygiene.kind}::"MemoryKind",
      ${hygiene.expiresAt},
      ${hygiene.entityKey},
      'gemini-embedding-2',
      768,
      true,
      ${vectorStr}::vector,
      NOW(),
      NOW()
    );
  `;

  return { id, content: cleanContent, category: cleanCategory };
}

/**
 * Updates an existing memory entry.
 * Re-embeds the content before writing to prevent content/vector drift.
 * If re-embedding fails, the existing record remains completely unchanged.
 */
export async function updateMemoryEntry(
  id: string,
  content: string,
  category: string,
): Promise<void> {
  const cleanContent = content.trim();
  const cleanCategory = category.trim().toLowerCase();

  if (!cleanContent) {
    throw new Error("Memory content cannot be empty.");
  }
  if (!cleanCategory) {
    throw new Error("Memory category cannot be empty.");
  }

  // 1. Generate new embedding first
  const vector = await generateGeminiEmbedding(cleanContent);
  const vectorStr = formatVectorForPg(vector);
  const hygiene = classifyMemoryItem(cleanContent, cleanCategory);

  const prisma = getPrisma();

  // 2. Update record atomically
  await prisma.$executeRaw`
    UPDATE "KnowledgeEmbedding"
    SET "content" = ${cleanContent},
        "category" = ${cleanCategory},
        "autoTitle" = ${hygiene.autoTitle},
        "kind" = ${hygiene.kind}::"MemoryKind",
        "expiresAt" = ${hygiene.expiresAt},
        "entityKey" = ${hygiene.entityKey},
        "embedding" = ${vectorStr}::vector,
        "updatedAt" = NOW()
    WHERE "id" = ${id};
  `;
}

/**
 * Soft-deletes a memory entry by setting isActive = false.
 */
export async function softDeleteMemoryEntry(id: string): Promise<void> {
  const prisma = getPrisma();
  await prisma.knowledgeEmbedding.update({
    where: { id },
    data: { isActive: false },
  });
}
