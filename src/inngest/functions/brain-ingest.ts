/**
 * @file brain-ingest.ts
 * @description Step-memoized Inngest workflow for Brain Knowledge Ingestion (`jarvis/brain.ingest`).
 *              Extracts text from B2 files, URLs, or GitHub repos and embeds chunks in batches
 *              of 5 per step via locked `gemini-embedding-2`, setting `ingestStatus: "ready"`.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { inngest } from "@/inngest/client";
import { getPrisma } from "@/server/db/prisma";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";
import {
  chunkTextForRag,
  embedBrainChunksBatch,
  extractDocumentText,
  fetchGitHubRepoKnowledge,
  fetchUrlKnowledge,
  type BrainSourceType,
} from "@/server/jarvis/rag/brain-ingest-service";
import { getB2ObjectBytes } from "@/server/jarvis/storage/b2-client";

const CHUNK_BATCH_SIZE = 5;

export const brainIngestFunction = inngest.createFunction(
  {
    id: "jarvis-brain-ingest",
    retries: 2,
    triggers: [{ event: "jarvis/brain.ingest" }],
  },
  async ({ event, step }) => {
    const data = event.data as {
      sourceType: BrainSourceType;
      title: string;
      category: string;
      isPublic: boolean;
      b2ObjectKey?: string | null;
      url?: string;
      repoSlug?: string;
      rawText?: string;
      sourceRef?: string | null;
      fileName?: string;
      mimeType?: string;
      placeholderId?: string | null;
    };

    try {
      const extracted = await step.run("extract-content", async () => {
        await incrementInngestStepUsage(1);

        if (data.rawText?.trim()) {
          return {
            title: data.title,
            sourceRef: data.sourceRef ?? null,
            text: data.rawText.trim(),
          };
        }

        if (data.sourceType === "file" && data.b2ObjectKey) {
          const buffer = await getB2ObjectBytes(data.b2ObjectKey);
          const text = await extractDocumentText({
            buffer,
            fileName: data.fileName || data.title,
            mimeType: data.mimeType || "text/plain",
          });
          return {
            title: data.title || data.fileName || "Uploaded Document",
            sourceRef: data.sourceRef ?? data.fileName ?? null,
            text,
          };
        }

        if (data.sourceType === "url" && data.url) {
          const scraped = await fetchUrlKnowledge(data.url);
          return {
            title: data.title || scraped.title,
            sourceRef: scraped.sourceRef,
            text: scraped.content,
          };
        }

        if (data.sourceType === "github" && data.repoSlug) {
          const repo = await fetchGitHubRepoKnowledge(data.repoSlug);
          return {
            title: data.title || repo.title,
            sourceRef: repo.sourceRef,
            text: repo.content,
          };
        }

        throw new Error("Insufficient source payload for brain-ingest.");
      });

      const chunks = chunkTextForRag(extracted.text);
      if (chunks.length === 0) {
        throw new Error("No extractable text content found to embed.");
      }

      const insertedIds: string[] = [];
      for (let i = 0; i < chunks.length; i += CHUNK_BATCH_SIZE) {
        const batchIndex = Math.floor(i / CHUNK_BATCH_SIZE);
        const slice = chunks.slice(i, i + CHUNK_BATCH_SIZE);

        const batchIds = await step.run(
          `chunk-and-embed-${batchIndex}`,
          async () => {
            await incrementInngestStepUsage(1);
            return embedBrainChunksBatch({
              chunks: slice,
              startIndex: i,
              totalChunks: chunks.length,
              sourceType: data.sourceType,
              title: extracted.title,
              sourceRef: extracted.sourceRef,
              b2ObjectKey: data.b2ObjectKey ?? null,
              category: data.category,
              isPublic: data.isPublic,
            });
          },
        );
        insertedIds.push(...batchIds);
      }

      if (data.placeholderId) {
        await step.run("cleanup-placeholder", async () => {
          await incrementInngestStepUsage(1);
          await getPrisma()
            .knowledgeEmbedding.delete({ where: { id: data.placeholderId! } })
            .catch(() => {});
        });
      }

      return {
        title: extracted.title,
        chunkCount: insertedIds.length,
        insertedIds,
      };
    } catch (err) {
      if (data.placeholderId) {
        await getPrisma()
          .knowledgeEmbedding.update({
            where: { id: data.placeholderId },
            data: {
              ingestStatus: "error",
              content: `Background ingestion error: ${
                err instanceof Error ? err.message : "Unknown failure"
              }`,
            },
          })
          .catch(() => {});
      }
      throw err;
    }
  },
);
