/**
 * @file brain-ingest-service.ts
 * @description Unified 4-tab Brain Knowledge Ingestion service supporting Files (PDF, DOCX via mammoth,
 *              TXT/MD), Web URLs (via Firecrawl Remote MCP), GitHub Repositories (README + metadata),
 *              and Manual Text notes. Chunks text (~800 chars overlapping), embeds via locked
 *              gemini-embedding-2 (768d), and enforces explicit `isPublic` firewall metadata.
 *
 * @responsibilities
 * - Split source documents into clean ~800-char overlapping chunks with preserved headings.
 * - Extract plain text from PDF (Gemini 4 Hydrogen multimodal), DOCX (mammoth), or UTF-8 text.
 * - Scrape URLs via Firecrawl (`scrapeUrlViaFirecrawl`) with clean fallback if unavailable.
 * - Fetch GitHub repository metadata + README safely for `owner/repo` references.
 * - Embed chunks into `KnowledgeEmbedding` with `title`, `sourceType`, `sourceRef`, and `isPublic`.
 * - Manage `KnowledgeEmbedding` listing, visibility toggle (`isPublic`), content edits, and deletion.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - mammoth: extractRawText for `.docx` files
 * - @/server/db/prisma: getPrisma
 * - ../embedding: formatVectorForPg, generateGeminiEmbedding
 * - ../mcp/firecrawl: scrapeUrlViaFirecrawl
 * - ../provider-secret-service: resolveProviderKey
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL
 * - ../router-config: LOCKED_EMBEDDING_CONFIG
 * - ../usage-log: recordApiUsage
 *
 * @usedBy
 * - src/app/api/admin/brain/ingest/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomUUID } from "node:crypto";
import mammoth from "mammoth";
import { getPrisma } from "@/server/db/prisma";
import {
  buildBrainDocB2Key,
  deleteB2Object,
  isB2Configured,
  uploadB2Object,
  type B2OperationDeps,
} from "../storage/b2-client";
import { formatVectorForPg, generateGeminiEmbedding } from "../embedding";
import { scrapeUrlViaFirecrawl } from "../mcp/firecrawl";
import { resolveProviderKey } from "../provider-secret-service";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import { LOCKED_EMBEDDING_CONFIG } from "../router-config";
import { recordApiUsage } from "../usage-log";

export const BRAIN_SOURCE_TYPES = [
  "chat",
  "file",
  "url",
  "github",
  "resume",
  "text",
] as const;

export type BrainSourceType = (typeof BRAIN_SOURCE_TYPES)[number];

export const DEFAULT_CHUNK_CHARS = 800;
export const DEFAULT_CHUNK_OVERLAP = 120;

/**
 * Splits long text into ~800-character overlapping chunks, preferring paragraph/sentence boundaries.
 */
export function chunkTextForRag(
  input: string,
  maxChars: number = DEFAULT_CHUNK_CHARS,
  overlapChars: number = DEFAULT_CHUNK_OVERLAP,
): string[] {
  const clean = input.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < clean.length) {
    let end = Math.min(cursor + maxChars, clean.length);
    if (end < clean.length) {
      const slice = clean.slice(cursor, end);
      const lastPara = slice.lastIndexOf("\n\n");
      const lastSentence = Math.max(
        slice.lastIndexOf(". "),
        slice.lastIndexOf(".\n"),
      );
      const splitOffset =
        lastPara > maxChars * 0.45
          ? lastPara
          : lastSentence > maxChars * 0.45
            ? lastSentence + 1
            : slice.lastIndexOf(" ");
      if (splitOffset > maxChars * 0.35) {
        end = cursor + splitOffset;
      }
    }

    const piece = clean.slice(cursor, end).trim();
    if (piece) {
      chunks.push(piece);
    }

    if (end >= clean.length) break;
    cursor = Math.max(cursor + 1, end - overlapChars);
  }

  return chunks;
}

export function normalizeGitHubRepoSlug(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(
    /^https?:\/\/github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+?)(?:\.git|\/.*)?$/i,
  );
  if (urlMatch) {
    return `${urlMatch[1]}/${urlMatch[2]}`;
  }
  const slugMatch = trimmed.match(/^([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/);
  if (slugMatch) {
    return `${slugMatch[1]}/${slugMatch[2]}`;
  }
  return null;
}

async function extractPdfTextWithGemini(
  buffer: Buffer,
  fileName: string,
): Promise<string> {
  const apiKey = await resolveProviderKey("gemini");
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is required to extract text from PDF uploads.",
    );
  }

  const startMs = performance.now();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "application/pdf",
                data: buffer.toString("base64"),
              },
            },
            {
              text: `Extract all factual text, headings, metrics, URLs, and notes cleanly from this PDF document (${fileName}) into plain markdown text for a personal knowledge base. Do not omit factual details.`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
  });

  const latencyMs = Math.round(performance.now() - startMs);
  if (!res.ok) {
    recordApiUsage({
      surface: "chat",
      operation: "completion",
      agentName: "BrainFileExtractor",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "low",
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });
    throw new Error(`Gemini PDF extraction failed (HTTP ${res.status}).`);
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
    agentName: "BrainFileExtractor",
    provider: "gemini",
    model: GEMINI_4_HYDROGEN_MODEL,
    thinkingLevel: "low",
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    latencyMs,
    statusCode: 200,
  });

  return (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
}

export async function extractDocumentText(params: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}): Promise<string> {
  const lowerName = params.fileName.toLowerCase();
  const isPdf =
    lowerName.endsWith(".pdf") ||
    params.mimeType.includes("pdf") ||
    params.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  if (isPdf) {
    return extractPdfTextWithGemini(params.buffer, params.fileName);
  }

  const isDocx =
    lowerName.endsWith(".docx") ||
    params.mimeType.includes(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
  if (isDocx) {
    const result = await mammoth.extractRawText({ buffer: params.buffer });
    return result.value.trim();
  }

  return params.buffer.toString("utf8").trim();
}

export async function fetchGitHubRepoKnowledge(
  slugOrUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ title: string; sourceRef: string; content: string }> {
  const slug = normalizeGitHubRepoSlug(slugOrUrl);
  if (!slug) {
    throw new Error(
      "Enter a valid GitHub repo as owner/repo or https://github.com/owner/repo.",
    );
  }

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Jarvis-Brain-Ingest/1.0",
  };
  const ghToken = process.env.GITHUB_TOKEN?.trim();
  if (ghToken) {
    headers.Authorization = `Bearer ${ghToken}`;
  }

  const [metaRes, readmeRes] = await Promise.all([
    fetchImpl(`https://api.github.com/repos/${slug}`, { headers }),
    fetchImpl(`https://api.github.com/repos/${slug}/readme`, {
      headers: {
        ...headers,
        Accept: "application/vnd.github.raw+json",
      },
    }),
  ]);

  let description = "";
  let topics: string[] = [];
  let language = "";
  if (metaRes.ok) {
    const meta = (await metaRes.json()) as {
      description?: string | null;
      topics?: string[];
      language?: string | null;
    };
    description = meta.description ?? "";
    topics = Array.isArray(meta.topics) ? meta.topics : [];
    language = meta.language ?? "";
  }

  let readmeText = "";
  if (readmeRes.ok) {
    readmeText = (await readmeRes.text()).trim();
  } else {
    const scraped = await scrapeUrlViaFirecrawl(`https://github.com/${slug}`);
    if (scraped.ok && scraped.content) {
      readmeText = scraped.content.trim();
    }
  }

  if (!readmeText && !description) {
    throw new Error(
      `Could not fetch metadata or README for GitHub repository "${slug}".`,
    );
  }

  const headerBlock = [
    `GitHub Repository: ${slug}`,
    language ? `Primary Language: ${language}` : "",
    topics.length > 0 ? `Topics: ${topics.join(", ")}` : "",
    description ? `Summary: ${description}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    title: `GitHub: ${slug}`,
    sourceRef: `https://github.com/${slug}`,
    content: `${headerBlock}\n\n${readmeText}`.trim(),
  };
}

export async function fetchUrlKnowledge(
  rawUrl: string,
): Promise<{ title: string; sourceRef: string; content: string }> {
  const cleanUrl = rawUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error("URL must begin with https:// or http://.");
  }

  const scraped = await scrapeUrlViaFirecrawl(cleanUrl);
  const content = scraped.content?.trim() ?? "";
  if (scraped.ok && content) {
    const headingMatch = content.match(/^#\s+(.+)$/m);
    const derivedTitle =
      headingMatch?.[1]?.trim() || new URL(cleanUrl).hostname;
    return {
      title: derivedTitle,
      sourceRef: cleanUrl,
      content,
    };
  }

  throw new Error(
    scraped.error || `Unable to extract readable content from ${cleanUrl}.`,
  );
}

export async function archiveBrainFileToB2(
  params: {
    docGroupId: string;
    fileName: string;
    buffer: Buffer;
    mimeType: string;
  },
  b2Deps?: B2OperationDeps,
): Promise<string | null> {
  const configured = await isB2Configured(b2Deps);
  if (!configured) return null;

  const key = buildBrainDocB2Key(params.docGroupId, params.fileName);
  await uploadB2Object(
    {
      key,
      body: params.buffer,
      contentType: params.mimeType || "application/octet-stream",
    },
    b2Deps,
  );
  return key;
}

export async function cleanupOrphanedBrainB2Object(
  b2ObjectKey: string | null | undefined,
  deps?: {
    countActiveRefsFn?: (key: string) => Promise<number>;
    b2Deps?: B2OperationDeps;
  },
): Promise<{ deleted: boolean }> {
  if (!b2ObjectKey?.trim()) return { deleted: false };

  const activeCount = deps?.countActiveRefsFn
    ? await deps.countActiveRefsFn(b2ObjectKey)
    : await getPrisma().knowledgeEmbedding.count({
        where: {
          b2ObjectKey,
          isActive: true,
        },
      });

  if (activeCount > 0) {
    return { deleted: false };
  }

  return deleteB2Object(b2ObjectKey, deps?.b2Deps);
}

export async function ingestBrainSource(params: {
  sourceType: BrainSourceType;
  title: string;
  sourceRef?: string | null;
  b2ObjectKey?: string | null;
  ingestStatus?: "processing" | "ready" | "error";
  rawText: string;
  category: string;
  isPublic: boolean;
  importanceScore?: number;
  embedFn?: (text: string) => Promise<number[]>;
  insertRowFn?: (row: {
    id: string;
    content: string;
    category: string;
    title: string;
    sourceType: string;
    sourceRef: string | null;
    b2ObjectKey: string | null;
    ingestStatus: string;
    isPublic: boolean;
    embeddingModel: string;
    vectorLiteral: string;
  }) => Promise<void>;
}): Promise<{
  insertedIds: string[];
  chunkCount: number;
  title: string;
  b2ObjectKey: string | null;
}> {
  const chunks = chunkTextForRag(params.rawText);
  if (chunks.length === 0) {
    throw new Error("No extractable text content found to embed.");
  }

  const prisma = params.insertRowFn ? null : getPrisma();
  const insertedIds: string[] = [];
  const ingestStatus = params.ingestStatus ?? "ready";
  const b2ObjectKey = params.b2ObjectKey ?? null;

  for (let i = 0; i < chunks.length; i++) {
    const chunkBody = chunks[i]!;
    const chunkLabel =
      chunks.length > 1
        ? `${params.title} (${i + 1}/${chunks.length})`
        : params.title;
    const vector = params.embedFn
      ? await params.embedFn(chunkBody)
      : await generateGeminiEmbedding(chunkBody);
    const id = randomUUID();
    const vectorLiteral = formatVectorForPg(vector);

    if (params.insertRowFn) {
      await params.insertRowFn({
        id,
        content: chunkBody,
        category: params.category,
        title: chunkLabel,
        sourceType: params.sourceType,
        sourceRef: params.sourceRef ?? null,
        b2ObjectKey,
        ingestStatus,
        isPublic: params.isPublic,
        embeddingModel: LOCKED_EMBEDDING_CONFIG.model,
        vectorLiteral,
      });
    } else if (prisma) {
      const autoTitle = chunkLabel.slice(0, 80);
      await prisma.$executeRaw`
        INSERT INTO "KnowledgeEmbedding"
          (id, content, category, title, "autoTitle", "sourceType", "sourceRef", "b2ObjectKey", "ingestStatus", "isPublic", "embeddingModel", dimensions, "isActive", "updatedAt", embedding)
        VALUES
          (${id}, ${chunkBody}, ${params.category}, ${chunkLabel}, ${autoTitle}, ${params.sourceType}, ${params.sourceRef ?? null}, ${b2ObjectKey}, ${ingestStatus}, ${params.isPublic}, ${LOCKED_EMBEDDING_CONFIG.model}, ${LOCKED_EMBEDDING_CONFIG.dimensions}, true, NOW(), ${vectorLiteral}::vector)
      `;
    }

    insertedIds.push(id);
  }

  return {
    insertedIds,
    chunkCount: insertedIds.length,
    title: params.title,
    b2ObjectKey,
  };
}

/**
 * Embeds and persists a slice of pre-chunked text segments (used by Inngest step-per-batch).
 */
export async function embedBrainChunksBatch(params: {
  chunks: string[];
  startIndex: number;
  totalChunks: number;
  sourceType: BrainSourceType;
  title: string;
  sourceRef?: string | null;
  b2ObjectKey?: string | null;
  category: string;
  isPublic: boolean;
}): Promise<string[]> {
  const prisma = getPrisma();
  const insertedIds: string[] = [];

  for (let offset = 0; offset < params.chunks.length; offset++) {
    const chunkBody = params.chunks[offset]!;
    const globalIdx = params.startIndex + offset;
    const chunkLabel =
      params.totalChunks > 1
        ? `${params.title} (${globalIdx + 1}/${params.totalChunks})`
        : params.title;

    const vector = await generateGeminiEmbedding(chunkBody);
    const id = randomUUID();
    const vectorLiteral = formatVectorForPg(vector);
    const autoTitle = chunkLabel.slice(0, 80);

    await prisma.$executeRaw`
      INSERT INTO "KnowledgeEmbedding"
        (id, content, category, title, "autoTitle", "sourceType", "sourceRef", "b2ObjectKey", "ingestStatus", "isPublic", "embeddingModel", dimensions, "isActive", "updatedAt", embedding)
      VALUES
        (${id}, ${chunkBody}, ${params.category}, ${chunkLabel}, ${autoTitle}, ${params.sourceType}, ${params.sourceRef ?? null}, ${params.b2ObjectKey ?? null}, 'ready', ${params.isPublic}, ${LOCKED_EMBEDDING_CONFIG.model}, ${LOCKED_EMBEDDING_CONFIG.dimensions}, true, NOW(), ${vectorLiteral}::vector)
    `;
    insertedIds.push(id);
  }

  return insertedIds;
}
