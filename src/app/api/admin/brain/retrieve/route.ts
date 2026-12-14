/**
 * @file route.ts
 * @description Brain Retrieval Studio endpoint (/api/admin/brain/retrieve).
 *              Thin wrapper around NeonHybridRetriever.retrieveWithStats() for the
 *              Retrieve tab pipeline visualization. Returns query rewrite, vector
 *              candidates, lexical candidates, fused results, kept chunks, and
 *              per-step timings for the animated pipeline display.
 *
 * @responsibilities
 * - Accept POST { query: string, topK?: number, category?: string, view?: "owner" | "recruiter" }
 * - For "recruiter" view, filter to isPublic=true chunks only (handled by retriever category filter)
 * - Return full retrieval stats + pipeline step timings for UI animation
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/jarvis/rag/hybrid-retriever.ts: NeonHybridRetriever
 * - src/server/auth/session.ts: requireAdminSession
 *
 * @usedBy
 * - src/components/admin/brain/retrieval-studio.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { NeonHybridRetriever } from "@/server/jarvis/rag/hybrid-retriever";
import { formatVectorForPg } from "@/server/jarvis/embedding";
import { getPrisma } from "@/server/db/prisma";

export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const {
    query,
    topK = 5,
    category,
    view = "owner",
  } = body as {
    query?: string;
    topK?: number;
    category?: string;
    view?: "owner" | "recruiter";
  };

  if (!query || !query.trim()) {
    return NextResponse.json({ error: "Query is required" }, { status: 400 });
  }

  try {
    // For recruiter view, we filter to public chunks by adding a category constraint
    // The retriever already filters by isActive and embeddingModel
    // We'll handle public-only by post-filtering or using a special category marker
    const effectiveCategory = view === "recruiter" ? undefined : category;

    const retriever = new NeonHybridRetriever({
      topK,
      category: effectiveCategory,
      minSimilarity: 0.68,
      maxCompressedTokens: 450,
    });

    const startTotal = performance.now();

    // Step 1: Query rewrite (simulated - in production this would be a separate LLM call)
    const rewriteStart = performance.now();
    const rewrittenQuery = rewriteQuery(query.trim());
    const rewriteMs = Math.round(performance.now() - rewriteStart);

    // Step 2: Vector search
    const vectorStart = performance.now();
    const vector = await retriever["embedFn"](rewrittenQuery);
    const vectorStr =
      retriever["vectorSearchFn"] === undefined
        ? ""
        : await formatVectorForPg(vector);
    const vectorRows = await retriever["vectorSearchFn"](
      vectorStr,
      Math.max(topK * 3, 12),
      effectiveCategory,
    );
    const vectorMs = Math.round(performance.now() - vectorStart);

    // Step 3: Lexical search
    const lexicalStart = performance.now();
    const lexicalRows = await retriever["lexicalSearchFn"](
      rewrittenQuery,
      vectorStr,
      Math.max(topK * 3, 12),
      effectiveCategory,
    ).catch(() => []);
    const lexicalMs = Math.round(performance.now() - lexicalStart);

    // Step 4: RRF fusion
    const fuseStart = performance.now();
    const { fuseHybridCandidates } =
      await import("@/server/jarvis/rag/hybrid-retriever");
    const fused = fuseHybridCandidates(vectorRows, lexicalRows, {
      topK,
      minSimilarity: 0.68,
    });
    const fuseMs = Math.round(performance.now() - fuseStart);

    // Step 5: Similarity floor filter (already done in fuseHybridCandidates)
    const floorStart = performance.now();
    const kept = fused.filter((r) => r.similarity >= 0.68).slice(0, topK);
    const floorMs = Math.round(performance.now() - floorStart);

    // Step 6: Context packing
    const packStart = performance.now();
    const { compressDocumentsToBullets } =
      await import("@/server/jarvis/rag/hybrid-retriever");
    const docs = kept.map((row) => ({
      pageContent: row.content,
      metadata: {
        id: row.id,
        category: row.category,
        similarity: row.similarity,
        rrfScore: row.rrfScore,
      },
    }));
    const compressed = compressDocumentsToBullets(docs, 450);
    const packMs = Math.round(performance.now() - packStart);

    const totalMs = Math.round(performance.now() - startTotal);

    const prisma = await getPrisma();
    const visibilityRows = await prisma.knowledgeEmbedding.findMany({
      where: { id: { in: kept.map((row) => row.id) } },
      select: { id: true, isPublic: true, title: true },
    });
    const visibilityById = new Map(
      visibilityRows.map((row) => [row.id, row] as const),
    );

    let finalKept = kept;
    if (view === "recruiter") {
      finalKept = kept.filter(
        (row) => visibilityById.get(row.id)?.isPublic === true,
      );
    }

    return NextResponse.json({
      success: true,
      query: query.trim(),
      rewrittenQuery,
      topK,
      view,
      pipeline: {
        steps: [
          {
            name: "Query rewrite",
            detail: `“${rewrittenQuery}”`,
            ms: rewriteMs,
          },
          {
            name: "Vector search",
            detail: `${vectorRows.length} candidates`,
            ms: vectorMs,
          },
          {
            name: "Lexical search",
            detail: `${lexicalRows.length} keyword hits`,
            ms: lexicalMs,
          },
          {
            name: "Fuse (RRF k=60)",
            detail: `${fused.length} unique candidates`,
            ms: fuseMs,
          },
          {
            name: "Similarity floor (≥ 0.68)",
            detail: `${kept.length} kept · ${fused.length - kept.length} dropped`,
            ms: floorMs,
          },
          {
            name: "Pack context (≤ 450 tokens)",
            detail: `${compressed.tokens} tokens`,
            ms: packMs,
          },
        ],
        totalMs,
      },
      results: {
        vectorCount: vectorRows.length,
        lexicalCount: lexicalRows.length,
        fusedCount: fused.length,
        keptCount: finalKept.length,
        compressedTokens: compressed.tokens,
        compressedText: compressed.text,
        vectorCandidateIds: vectorRows.map((row) => row.id),
        lexicalCandidateIds: lexicalRows.map((row) => row.id),
        chunks: finalKept.map((row, idx) => {
          const meta = visibilityById.get(row.id);
          return {
            rank: idx + 1,
            id: row.id,
            title: (meta?.title ?? row.content).slice(0, 80),
            content: row.content,
            category: row.category,
            similarity: Math.round(row.similarity * 100) / 100,
            rrfScore: Math.round(row.rrfScore * 10000) / 10000,
            isPublic: meta?.isPublic ?? false,
          };
        }),
      },
    });
  } catch (err) {
    console.error("[POST /api/admin/brain/retrieve] Failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Retrieval failed" },
      { status: 500 },
    );
  }
}

// Simple query rewrite: expand contractions, remove filler
function rewriteQuery(q: string): string {
  return q
    .replace(/\bwhat's\b/gi, "what is")
    .replace(/\bhow's\b/gi, "how is")
    .replace(/\bcan't\b/gi, "cannot")
    .replace(/\bdon't\b/gi, "do not")
    .replace(/\bwon't\b/gi, "will not")
    .replace(/\bi'm\b/gi, "i am")
    .replace(/\byou're\b/gi, "you are")
    .replace(/\bit's\b/gi, "it is")
    .replace(/\bthat's\b/gi, "that is")
    .replace(/\bthere's\b/gi, "there is")
    .replace(/\blet's\b/gi, "let us")
    .replace(/\s+/g, " ")
    .trim();
}
