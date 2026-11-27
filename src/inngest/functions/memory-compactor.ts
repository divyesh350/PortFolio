/**
 * @file memory-compactor.ts
 * @description Step-memoized Inngest workflow for Nightly Memory Compactor (`jarvis/brain.compact`).
 *              Partitions active KnowledgeEmbedding rows strictly by `(category, isPublic)` and
 *              merges cosine >= 0.82 clusters one cluster per durable step.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { inngest } from "@/inngest/client";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";
import { resolveProviderKey } from "@/server/jarvis/provider-secret-service";
import {
  findMemoryCompactionClusters,
  mergeAndSupersedeCluster,
} from "@/server/jarvis/rag/memory-compactor";

export const memoryCompactorFunction = inngest.createFunction(
  {
    id: "jarvis-nightly-memory-compactor",
    retries: 2,
    triggers: [{ event: "jarvis/brain.compact" }],
  },
  async ({ step }) => {
    const startMs = Date.now();

    const clusterData = await step.run("find-clusters", async () => {
      await incrementInngestStepUsage(1);
      const geminiKey = await resolveProviderKey("gemini");
      if (!geminiKey) {
        return { missingKey: true, clusters: [] };
      }
      const clusters = await findMemoryCompactionClusters();
      return { missingKey: false, clusters };
    });

    if (clusterData.missingKey) {
      await step.run("log-missing-key", async () => {
        await incrementInngestStepUsage(1);
        await recordCronRun({
          jobKey: "system:memory_compactor",
          jobKind: "system",
          engine: "inngest",
          status: "skipped",
          summary: "Skipped: GEMINI_API_KEY unavailable",
          latencyMs: Date.now() - startMs,
        });
      });
      return { clustersMerged: 0, rowsSuperseded: 0 };
    }

    let clustersMerged = 0;
    let rowsSuperseded = 0;

    for (let i = 0; i < clusterData.clusters.length; i++) {
      const cluster = clusterData.clusters[i]!;
      const merged = await step.run(`merge-cluster-${i}`, async () => {
        await incrementInngestStepUsage(1);
        return mergeAndSupersedeCluster(cluster);
      });
      clustersMerged++;
      rowsSuperseded += merged.rowsSuperseded;
    }

    await step.run("log-run", async () => {
      await incrementInngestStepUsage(1);
      await recordCronRun({
        jobKey: "system:memory_compactor",
        jobKind: "system",
        engine: "inngest",
        status: "ok",
        summary: `Compacted ${clustersMerged} clusters (${rowsSuperseded} redundant rows superseded)`,
        latencyMs: Date.now() - startMs,
      });
    });

    return { clustersMerged, rowsSuperseded };
  },
);
