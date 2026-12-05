/**
 * @file hybrid-retriever.ts
 * @description Adaptive Neon Postgres Hybrid RAG retriever extending `@langchain/core` `BaseRetriever`.
 *              Combines locked 768d Gemini cosine similarity (`<=>`) with lexical `ts_rank` +
 *              `pg_trgm` similarity, fuses rankings via Reciprocal Rank Fusion (RRF),
 *              drops chunks below 0.68 cosine similarity, and compresses bullets to <= 450 tokens.
 *
 * @responsibilities
 * - Embed the standalone query once via `generateGeminiEmbedding` (locked `gemini-embedding-2`).
 * - Execute vector cosine similarity and lexical FTS/pg_trgm queries in parallel.
 * - Perform TypeScript RRF ranking and filter strictly to cosine similarity >= 0.68.
 * - Compress retrieved documents into a bullet block capped at 450 tokens.
 * - Support injectable embedder and SQL query functions for database-free unit tests.
 *
 * @dependencies
 * - @langchain/core/callbacks/manager: CallbackManagerForRetrieverRun
 * - @langchain/core/documents: Document
 * - @langchain/core/retrievers: BaseRetriever
 * - src/server/db/prisma.ts: Prisma client accessor
 * - src/server/jarvis/embedding.ts: generateGeminiEmbedding, formatVectorForPg
 * - src/server/jarvis/router-config.ts: LOCKED_EMBEDDING_CONFIG
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/brain-agent.ts
 * - src/server/jarvis/graph/agents/strategy-agent.ts
 * - src/server/jarvis/graph/agents/*
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import type { CallbackManagerForRetrieverRun } from "@langchain/core/callbacks/manager";
import { Document } from "@langchain/core/documents";
import {
  BaseRetriever,
  type BaseRetrieverInput,
} from "@langchain/core/retrievers";
import { getPrisma } from "@/server/db/prisma";
import { formatVectorForPg, generateGeminiEmbedding } from "../embedding";
import { LOCKED_EMBEDDING_CONFIG } from "../router-config";

export const DEFAULT_RAG_TOP_K = 4;
export const MIN_COSINE_SIMILARITY = 0.68;
export const MAX_COMPRESSED_RAG_TOKENS = 450;
const RRF_K = 60;

export interface HybridCandidateRow {
  id: string;
  content: string;
  category: string;
  similarity: number;
  lexicalScore?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface HybridRetrievalStats {
  docs: Document[];
  compressedBlock: string;
  chunkCount: number;
  compressedTokens: number;
  sqlLatencyMs: number;
}

export interface NeonHybridRetrieverOptions extends BaseRetrieverInput {
  topK?: number;
  minSimilarity?: number;
  category?: string;
  maxCompressedTokens?: number;
  embedFn?: (query: string) => Promise<number[]>;
  vectorSearchFn?: (
    vectorStr: string,
    limit: number,
    category?: string,
  ) => Promise<HybridCandidateRow[]>;
  lexicalSearchFn?: (
    query: string,
    vectorStr: string,
    limit: number,
    category?: string,
  ) => Promise<HybridCandidateRow[]>;
}

/**
 * Conservative token estimator (~4 chars per token) for prompt-budget enforcement.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Reciprocal Rank Fusion (RRF) in TypeScript across vector and lexical rankings.
 * Strictly drops any chunk with cosine similarity (`1 - distance`) below `minSimilarity` (default 0.68).
 */
export function fuseHybridCandidates(
  vectorRows: HybridCandidateRow[],
  lexicalRows: HybridCandidateRow[],
  options?: {
    topK?: number;
    minSimilarity?: number;
    rrfK?: number;
  },
): Array<HybridCandidateRow & { rrfScore: number }> {
  const topK = Math.max(1, options?.topK ?? DEFAULT_RAG_TOP_K);
  const minSimilarity = options?.minSimilarity ?? MIN_COSINE_SIMILARITY;
  const rrfK = options?.rrfK ?? RRF_K;

  const byId = new Map<string, HybridCandidateRow & { rrfScore: number }>();

  vectorRows.forEach((row, idx) => {
    const similarity = Number(row.similarity);
    if (!Number.isFinite(similarity) || similarity < minSimilarity) return;
    const score = 1 / (rrfK + idx + 1);
    const existing = byId.get(row.id);
    if (existing) {
      existing.rrfScore += score;
      existing.similarity = Math.max(existing.similarity, similarity);
    } else {
      byId.set(row.id, { ...row, similarity, rrfScore: score });
    }
  });

  lexicalRows.forEach((row, idx) => {
    const similarity = Number(row.similarity);
    if (!Number.isFinite(similarity) || similarity < minSimilarity) return;
    const score = 1 / (rrfK + idx + 1);
    const existing = byId.get(row.id);
    if (existing) {
      existing.rrfScore += score;
      existing.similarity = Math.max(existing.similarity, similarity);
    } else {
      byId.set(row.id, { ...row, similarity, rrfScore: score });
    }
  });

  return Array.from(byId.values())
    .sort((a, b) => b.rrfScore - a.rrfScore || b.similarity - a.similarity)
    .slice(0, topK);
}

/**
 * Compresses retrieved memory documents into a concise bullet block capped at `maxTokens` (default 450).
 */
export function compressDocumentsToBullets(
  docs: Array<{ pageContent: string; metadata?: Record<string, unknown> }>,
  maxTokens: number = MAX_COMPRESSED_RAG_TOKENS,
): { text: string; tokens: number; includedCount: number } {
  if (docs.length === 0 || maxTokens <= 0) {
    return { text: "", tokens: 0, includedCount: 0 };
  }

  const maxChars = maxTokens * 4;
  const lines: string[] = [];
  let usedChars = 0;

  for (const doc of docs) {
    const category =
      typeof doc.metadata?.category === "string"
        ? doc.metadata.category
        : "personal";
    const clean = doc.pageContent.replace(/\s+/g, " ").trim();
    if (!clean) continue;

    const bullet = `- [${category}] ${clean}`;
    const separatorChars = lines.length > 0 ? 1 : 0;

    if (usedChars + separatorChars + bullet.length <= maxChars) {
      lines.push(bullet);
      usedChars += separatorChars + bullet.length;
      continue;
    }

    const remaining = maxChars - usedChars - separatorChars;
    if (remaining >= 24) {
      lines.push(`${bullet.slice(0, remaining - 3).trimEnd()}...`);
    }
    break;
  }

  const text = lines.join("\n");
  return {
    text,
    tokens: estimateTokens(text),
    includedCount: lines.length,
  };
}

async function defaultVectorSearch(
  vectorStr: string,
  limit: number,
  category?: string,
): Promise<HybridCandidateRow[]> {
  const prisma = getPrisma();
  const model = LOCKED_EMBEDDING_CONFIG.model;

  if (category && category !== "all") {
    return prisma.$queryRaw<HybridCandidateRow[]>`
      SELECT
        id,
        content,
        category,
        "createdAt",
        "updatedAt",
        (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
      FROM "KnowledgeEmbedding"
      WHERE "isActive" = true
        AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
        AND "embeddingModel" = ${model}
        AND embedding IS NOT NULL
        AND category = ${category}
      ORDER BY (embedding <=> ${vectorStr}::vector) ASC
      LIMIT ${limit};
    `;
  }

  return prisma.$queryRaw<HybridCandidateRow[]>`
    SELECT
      id,
      content,
      category,
      "createdAt",
      "updatedAt",
      (1 - (embedding <=> ${vectorStr}::vector)) AS similarity
    FROM "KnowledgeEmbedding"
    WHERE "isActive" = true
      AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
      AND "embeddingModel" = ${model}
      AND embedding IS NOT NULL
    ORDER BY (embedding <=> ${vectorStr}::vector) ASC
    LIMIT ${limit};
  `;
}

async function defaultLexicalSearch(
  query: string,
  vectorStr: string,
  limit: number,
  category?: string,
): Promise<HybridCandidateRow[]> {
  const prisma = getPrisma();
  const model = LOCKED_EMBEDDING_CONFIG.model;

  if (category && category !== "all") {
    return prisma.$queryRaw<HybridCandidateRow[]>`
      SELECT
        id,
        content,
        category,
        "createdAt",
        "updatedAt",
        (1 - (embedding <=> ${vectorStr}::vector)) AS similarity,
        (
          ts_rank(to_tsvector('simple', content), plainto_tsquery('simple', ${query}))
          + GREATEST(similarity(content, ${query}), word_similarity(${query}, content))
        ) AS "lexicalScore"
      FROM "KnowledgeEmbedding"
      WHERE "isActive" = true
        AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
        AND "embeddingModel" = ${model}
        AND embedding IS NOT NULL
        AND category = ${category}
        AND (
          to_tsvector('simple', content) @@ plainto_tsquery('simple', ${query})
          OR content % ${query}
          OR word_similarity(${query}, content) > 0.3
        )
      ORDER BY "lexicalScore" DESC
      LIMIT ${limit};
    `;
  }

  return prisma.$queryRaw<HybridCandidateRow[]>`
    SELECT
      id,
      content,
      category,
      "createdAt",
      "updatedAt",
      (1 - (embedding <=> ${vectorStr}::vector)) AS similarity,
      (
        ts_rank(to_tsvector('simple', content), plainto_tsquery('simple', ${query}))
        + GREATEST(similarity(content, ${query}), word_similarity(${query}, content))
      ) AS "lexicalScore"
    FROM "KnowledgeEmbedding"
    WHERE "isActive" = true
      AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
      AND "embeddingModel" = ${model}
      AND embedding IS NOT NULL
      AND (
        to_tsvector('simple', content) @@ plainto_tsquery('simple', ${query})
        OR content % ${query}
        OR word_similarity(${query}, content) > 0.3
      )
    ORDER BY "lexicalScore" DESC
    LIMIT ${limit};
  `;
}

export class NeonHybridRetriever extends BaseRetriever {
  lc_namespace = ["jarvis", "rag", "neon_hybrid_retriever"];

  private readonly topK: number;
  private readonly minSimilarity: number;
  private readonly category?: string;
  private readonly maxCompressedTokens: number;
  private readonly embedFn: (query: string) => Promise<number[]>;
  private readonly vectorSearchFn: typeof defaultVectorSearch;
  private readonly lexicalSearchFn: typeof defaultLexicalSearch;

  constructor(options?: NeonHybridRetrieverOptions) {
    super(options);
    this.topK = options?.topK ?? DEFAULT_RAG_TOP_K;
    this.minSimilarity = options?.minSimilarity ?? MIN_COSINE_SIMILARITY;
    this.category = options?.category;
    this.maxCompressedTokens =
      options?.maxCompressedTokens ?? MAX_COMPRESSED_RAG_TOKENS;
    this.embedFn = options?.embedFn ?? generateGeminiEmbedding;
    this.vectorSearchFn = options?.vectorSearchFn ?? defaultVectorSearch;
    this.lexicalSearchFn = options?.lexicalSearchFn ?? defaultLexicalSearch;
  }

  async retrieveWithStats(query: string): Promise<HybridRetrievalStats> {
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      return {
        docs: [],
        compressedBlock: "",
        chunkCount: 0,
        compressedTokens: 0,
        sqlLatencyMs: 0,
      };
    }

    const vector = await this.embedFn(cleanQuery);
    const vectorStr = formatVectorForPg(vector);
    const candidateLimit = Math.max(this.topK * 3, 12);

    const sqlStart = performance.now();
    const [vectorRows, lexicalRows] = await Promise.all([
      this.vectorSearchFn(vectorStr, candidateLimit, this.category),
      this.lexicalSearchFn(
        cleanQuery,
        vectorStr,
        candidateLimit,
        this.category,
      ).catch(() => [] as HybridCandidateRow[]),
    ]);
    const sqlLatencyMs = Math.round(performance.now() - sqlStart);

    const fused = fuseHybridCandidates(vectorRows, lexicalRows, {
      topK: this.topK,
      minSimilarity: this.minSimilarity,
    });

    const docs = fused.map(
      (row) =>
        new Document({
          id: row.id,
          pageContent: row.content,
          metadata: {
            id: row.id,
            category: row.category,
            similarity: row.similarity,
            rrfScore: row.rrfScore,
          },
        }),
    );

    const compressed = compressDocumentsToBullets(
      docs,
      this.maxCompressedTokens,
    );

    return {
      docs,
      compressedBlock: compressed.text,
      chunkCount: docs.length,
      compressedTokens: compressed.tokens,
      sqlLatencyMs,
    };
  }

  override async _getRelevantDocuments(
    query: string,
    _runManager?: CallbackManagerForRetrieverRun,
  ): Promise<Document[]> {
    void _runManager;
    const stats = await this.retrieveWithStats(query);
    return stats.docs;
  }
}
