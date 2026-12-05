/**
 * @file embedding.ts
 * @description Direct Gemini embedding generator locked to `gemini-embedding-2` at 768 dimensions.
 *              Guarantees vector space consistency across all memory entries.
 *
 * @responsibilities
 * - Call Google Gemini's REST API endpoint for embedContent directly.
 * - Lock model to gemini-embedding-2 and dimensions to 768.
 * - Enforce no fallback to other models or providers.
 * - Format vectors for PostgreSQL pgvector storage and cosine queries.
 *
 * @dependencies
 * - src/server/jarvis/router-config.ts: Endpoint and model configuration
 *
 * @usedBy
 * - src/server/jarvis/memory-repository.ts
 * - src/server/jarvis/fact-extraction.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { LOCKED_EMBEDDING_CONFIG } from "./router-config";
import { resolveProviderKey } from "./provider-secret-service";
import { recordApiUsage } from "./usage-log";

export class EmbeddingError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "EmbeddingError";
  }
}

/**
 * Generates a 768-dimensional embedding vector for text using Gemini embedContent.
 * Calls Gemini directly; no fallback is permitted to avoid mixing vector spaces.
 *
 * @param text - The content string to embed
 * @returns 768-element array of floating point numbers
 * @throws {EmbeddingError} If GEMINI_API_KEY is missing or the API returns an error
 */
export async function generateGeminiEmbedding(text: string): Promise<number[]> {
  const apiKey = await resolveProviderKey("gemini");

  if (!apiKey) {
    throw new EmbeddingError(
      `Cannot generate embeddings: ${LOCKED_EMBEDDING_CONFIG.apiKeyEnv} is not configured in database or environment.`,
    );
  }

  const trimmed = text.trim();
  if (!trimmed) {
    throw new EmbeddingError(
      "Cannot generate embedding for empty text content.",
    );
  }

  const url = LOCKED_EMBEDDING_CONFIG.endpoint;

  const payload = {
    content: {
      parts: [{ text: trimmed }],
    },
    outputDimensionality: LOCKED_EMBEDDING_CONFIG.dimensions,
  };

  const startTime = performance.now();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
    });

    const latencyMs = Math.round(performance.now() - startTime);

    if (!response.ok) {
      recordApiUsage({
        surface: "embedding",
        operation: "embed",
        provider: "gemini",
        model: LOCKED_EMBEDDING_CONFIG.model,
        latencyMs,
        statusCode: response.status,
        errorMessage: `HTTP ${response.status}`,
      });
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const usageMeta = data?.usageMetadata as
      { promptTokenCount?: number; totalTokenCount?: number } | undefined;
    const promptTokens = usageMeta?.promptTokenCount ?? 0;
    const totalTokens = usageMeta?.totalTokenCount ?? promptTokens;

    recordApiUsage({
      surface: "embedding",
      operation: "embed",
      provider: "gemini",
      model: LOCKED_EMBEDDING_CONFIG.model,
      promptTokens,
      completionTokens: 0,
      totalTokens,
      latencyMs,
      statusCode: 200,
    });
    const values: unknown = data?.embedding?.values;

    if (
      !Array.isArray(values) ||
      values.length !== LOCKED_EMBEDDING_CONFIG.dimensions
    ) {
      throw new Error(
        `Unexpected embedding shape: expected ${LOCKED_EMBEDDING_CONFIG.dimensions} numbers, received ${
          Array.isArray(values) ? values.length : typeof values
        }`,
      );
    }

    return values as number[];
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith("HTTP "))) {
      const latencyMs = Math.round(performance.now() - startTime);
      recordApiUsage({
        surface: "embedding",
        operation: "embed",
        provider: "gemini",
        model: LOCKED_EMBEDDING_CONFIG.model,
        latencyMs,
        statusCode: 500,
        errorMessage: "EMBED_FAILED",
      });
    }
    throw new EmbeddingError(
      `Failed to generate Gemini embedding with ${LOCKED_EMBEDDING_CONFIG.model}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      error,
    );
  }
}

/**
 * Converts a numeric float array to a pgvector string representation: '[0.0123,-0.0456,...]'
 */
export function formatVectorForPg(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
