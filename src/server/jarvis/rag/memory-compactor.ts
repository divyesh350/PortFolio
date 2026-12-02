/**
 * @file memory-compactor.ts
 * @description Nightly Memory Compactor (scheduled 02:30 IST / manual trigger on /admin/schedules).
 *              Clusters active KnowledgeEmbedding rows per category + isPublic visibility partition
 *              at cosine similarity >= 0.82 and merges redundant duplicates into a canonical lossless
 *              record via Gemini 4 Hydrogen, superseding duplicates safely.
 *
 * @responsibilities
 * - Fetch active KnowledgeEmbedding vectors partitioned strictly by `(category, isPublic)`.
 * - Cluster pairwise cosine >= 0.82 entries via connected components.
 * - Synthesize canonical lossless summaries via Gemini 4 Hydrogen and re-embed with gemini-embedding-2.
 * - Atomically insert canonical row and mark cluster members inactive (`supersededById`).
 * - Record CronRunLog execution status.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - @/server/db/prisma: getPrisma
 * - ../cron-log-repository: recordCronRun
 * - ../embedding: formatVectorForPg, generateGeminiEmbedding
 * - ../provider-secret-service: resolveProviderKey
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL
 * - ../router-config: LOCKED_EMBEDDING_CONFIG
 * - ../usage-log: recordApiUsage
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 * - src/app/api/admin/schedules/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/server/db/prisma";
import { recordCronRun } from "../cron-log-repository";
import { formatVectorForPg, generateGeminiEmbedding } from "../embedding";
import { resolveProviderKey } from "../provider-secret-service";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import { LOCKED_EMBEDDING_CONFIG } from "../router-config";
import { recordApiUsage } from "../usage-log";

export const COMPACTOR_COSINE_THRESHOLD = 0.82;
export const COMPACTOR_MAX_CLUSTERS_PER_RUN = 10;

export interface CompactorMemoryRow {
  id: string;
  content: string;
  category: string;
  title: string | null;
  sourceType: string;
  sourceRef: string | null;
  isPublic: boolean;
  vectorText: string;
}

export function parsePgVector(raw: string): number[] {
  const cleaned = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!cleaned) return [];
  const nums = cleaned.split(",").map((s) => Number(s.trim()));
  return nums.every((n) => Number.isFinite(n)) ? nums : [];
}

export function cosineSimilarityVectors(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Finds connected components of size >= 2 among rows whose vectors have cosine >= threshold.
 * Strictly expects rows already filtered to matching `(category, isPublic)` visibility partition.
 */
export function findMemoryMergeClusters<T extends { vectorText: string }>(
  rows: T[],
  threshold: number = COMPACTOR_COSINE_THRESHOLD,
): T[][] {
  if (rows.length < 2) return [];

  const vectors = rows.map((r) => parsePgVector(r.vectorText));
  const visited = new Set<number>();
  const clusters: T[][] = [];

  for (let i = 0; i < rows.length; i++) {
    if (visited.has(i) || vectors[i]!.length === 0) continue;

    const queue = [i];
    const component: number[] = [];
    visited.add(i);

    while (queue.length > 0) {
      const curr = queue.shift()!;
      component.push(curr);

      for (let j = 0; j < rows.length; j++) {
        if (visited.has(j) || vectors[j]!.length === 0) continue;
        const sim = cosineSimilarityVectors(vectors[curr]!, vectors[j]!);
        if (sim >= threshold) {
          visited.add(j);
          queue.push(j);
        }
      }
    }

    if (component.length >= 2) {
      clusters.push(component.map((idx) => rows[idx]!));
    }
  }

  return clusters;
}

async function defaultMergeClusterWithGemini(
  items: Array<{ content: string; category: string }>,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const startMs = performance.now();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;

  const prompt = `Merge these overlapping personal memory statements (category: ${items[0]?.category ?? "personal"}) into ONE concise, lossless canonical memory statement.
Preserve every distinct concrete number, date, URL, proper noun, preference, or constraint. Drop redundant phrasing only. Return plain text only (no markdown headings or bullets).

Entries to merge:
${items.map((item, idx) => `${idx + 1}. ${item.content}`).join("\n")}`;

  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 320,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
  });

  const latencyMs = Math.round(performance.now() - startMs);
  if (!res.ok) {
    recordApiUsage({
      surface: "chat",
      operation: "completion",
      agentName: "MemoryCompactor",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "low",
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });
    throw new Error(
      `Memory compactor Gemini merge failed (HTTP ${res.status})`,
    );
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  recordApiUsage({
    surface: "chat",
    operation: "completion",
    agentName: "MemoryCompactor",
    provider: "gemini",
    model: GEMINI_4_HYDROGEN_MODEL,
    thinkingLevel: "low",
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    latencyMs,
    statusCode: 200,
  });

  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();

  if (!text) {
    throw new Error("Memory compactor returned empty canonical text.");
  }

  return text;
}

export interface MemoryCompactionResult {
  clustersMerged: number;
  rowsSuperseded: number;
  skippedReason?: string;
}

export async function findMemoryCompactionClusters(options?: {
  threshold?: number;
  maxClusters?: number;
  loadActiveRowsFn?: () => Promise<CompactorMemoryRow[]>;
}): Promise<CompactorMemoryRow[][]> {
  const threshold = options?.threshold ?? COMPACTOR_COSINE_THRESHOLD;
  const maxClusters = options?.maxClusters ?? COMPACTOR_MAX_CLUSTERS_PER_RUN;

  const rows: CompactorMemoryRow[] = options?.loadActiveRowsFn
    ? await options.loadActiveRowsFn()
    : await getPrisma().$queryRaw<CompactorMemoryRow[]>`
        SELECT
          id,
          content,
          category,
          title,
          "sourceType",
          "sourceRef",
          "isPublic",
          embedding::text AS "vectorText"
        FROM "KnowledgeEmbedding"
        WHERE "isActive" = true
          AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
          AND "ingestStatus" = 'ready'
          AND embedding IS NOT NULL
        ORDER BY "createdAt" DESC
        LIMIT 400
      `;

  // Strictly partition by (category, isPublic) so public portfolio knowledge
  // can NEVER be merged with private personal facts!
  const partitions = new Map<string, CompactorMemoryRow[]>();
  for (const row of rows) {
    const partitionKey = `${row.category}:${row.isPublic ? "public" : "private"}`;
    const bucket = partitions.get(partitionKey) ?? [];
    bucket.push(row);
    partitions.set(partitionKey, bucket);
  }

  const allClusters: CompactorMemoryRow[][] = [];
  for (const bucket of partitions.values()) {
    const bucketClusters = findMemoryMergeClusters(bucket, threshold);
    allClusters.push(...bucketClusters);
  }

  return allClusters.slice(0, maxClusters);
}

export async function mergeAndSupersedeCluster(
  cluster: CompactorMemoryRow[],
  options?: {
    apiKey?: string | null;
    fetchImpl?: typeof fetch;
    mergeClusterFn?: (items: CompactorMemoryRow[]) => Promise<string>;
    embedFn?: (text: string) => Promise<number[]>;
    applyMergeFn?: (params: {
      canonicalId: string;
      canonicalContent: string;
      vectorLiteral: string;
      embeddingModel: string;
      cluster: CompactorMemoryRow[];
    }) => Promise<void>;
  },
): Promise<{ canonicalId: string; rowsSuperseded: number }> {
  const geminiKey =
    options?.apiKey !== undefined
      ? options.apiKey
      : options?.mergeClusterFn
        ? null
        : await resolveProviderKey("gemini");

  if (!options?.mergeClusterFn && !geminiKey) {
    throw new Error("GEMINI_API_KEY is required for memory cluster merge.");
  }

  const mergedText = options?.mergeClusterFn
    ? await options.mergeClusterFn(cluster)
    : await defaultMergeClusterWithGemini(
        cluster,
        geminiKey!,
        options?.fetchImpl ?? fetch,
      );

  const vector = options?.embedFn
    ? await options.embedFn(mergedText)
    : await generateGeminiEmbedding(mergedText);

  const canonicalId = randomUUID();
  const vectorLiteral = formatVectorForPg(vector);

  if (options?.applyMergeFn) {
    await options.applyMergeFn({
      canonicalId,
      canonicalContent: mergedText,
      vectorLiteral,
      embeddingModel: LOCKED_EMBEDDING_CONFIG.model,
      cluster,
    });
  } else {
    const rep = cluster[0]!;
    const memberIds = cluster.map((c) => c.id);

    await getPrisma().$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "KnowledgeEmbedding"
          (id, content, category, title, "sourceType", "sourceRef", "ingestStatus", "isPublic", "embeddingModel", dimensions, "isActive", "updatedAt", embedding)
        VALUES
          (${canonicalId}, ${mergedText}, ${rep.category}, ${rep.title ?? "Compacted memory"}, ${rep.sourceType}, ${rep.sourceRef}, 'ready', ${rep.isPublic}, ${LOCKED_EMBEDDING_CONFIG.model}, ${LOCKED_EMBEDDING_CONFIG.dimensions}, true, NOW(), ${vectorLiteral}::vector)
      `;

      await tx.knowledgeEmbedding.updateMany({
        where: { id: { in: memberIds } },
        data: {
          isActive: false,
          supersededById: canonicalId,
        },
      });
    });
  }

  return { canonicalId, rowsSuperseded: cluster.length };
}

export async function runNightlyMemoryCompaction(options?: {
  threshold?: number;
  maxClusters?: number;
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
  loadActiveRowsFn?: () => Promise<CompactorMemoryRow[]>;
  mergeClusterFn?: (items: CompactorMemoryRow[]) => Promise<string>;
  embedFn?: (text: string) => Promise<number[]>;
  applyMergeFn?: (params: {
    canonicalId: string;
    canonicalContent: string;
    vectorLiteral: string;
    embeddingModel: string;
    cluster: CompactorMemoryRow[];
  }) => Promise<void>;
  skipCronLog?: boolean;
  engine?: "qstash" | "inngest" | "manual";
}): Promise<MemoryCompactionResult> {
  const startMs = performance.now();
  const engine = options?.engine ?? "qstash";

  let geminiKey = options?.apiKey;
  if (!options?.mergeClusterFn && geminiKey === undefined) {
    geminiKey = await resolveProviderKey("gemini");
  }
  if (!options?.mergeClusterFn && !geminiKey) {
    const result: MemoryCompactionResult = {
      clustersMerged: 0,
      rowsSuperseded: 0,
      skippedReason: "GEMINI_API_KEY missing",
    };
    if (!options?.skipCronLog) {
      await recordCronRun({
        jobKey: "system:memory_compactor",
        jobKind: "system",
        engine,
        status: "skipped",
        summary: "Skipped: GEMINI_API_KEY unavailable",
        latencyMs: Math.round(performance.now() - startMs),
      });
    }
    return result;
  }

  const selectedClusters = await findMemoryCompactionClusters({
    threshold: options?.threshold,
    maxClusters: options?.maxClusters,
    loadActiveRowsFn: options?.loadActiveRowsFn,
  });

  let clustersMerged = 0;
  let rowsSuperseded = 0;

  for (const cluster of selectedClusters) {
    try {
      const merged = await mergeAndSupersedeCluster(cluster, {
        ...options,
        apiKey: geminiKey,
      });
      clustersMerged++;
      rowsSuperseded += merged.rowsSuperseded;
    } catch (err) {
      console.warn("[MemoryCompactor] Cluster merge failed:", err);
    }
  }

  if (!options?.skipCronLog) {
    await recordCronRun({
      jobKey: "system:memory_compactor",
      jobKind: "system",
      engine,
      status: "ok",
      summary: `Compacted ${clustersMerged} clusters (${rowsSuperseded} redundant rows superseded)`,
      latencyMs: Math.round(performance.now() - startMs),
    });
  }

  return {
    clustersMerged,
    rowsSuperseded,
  };
}
