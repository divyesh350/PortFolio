/**
 * @file self-trainer.ts
 * @description 4-step memoized Inngest workflow for Living Self-Training Compiler (`jarvis/training.compile`).
 *              Executes nightly at 03:00 IST, after Resume Sync, or manually via /admin/brain or /admin/schedules:
 *              1. gather-sources
 *              2. compile-master-dossier
 *              3. compile-sft-and-dpo
 *              4. publish-to-b2-and-cache
 *
 * @responsibilities
 * - Skip gracefully and log to CronRunLog when paused (unless `forceRun: true`).
 * - Memoize LLM synthesis steps independently and increment monthly Inngest step quota.
 * - Never serialize provider API keys into Inngest step output state.
 *
 * @dependencies
 * - @/inngest/client: inngest
 * - @/server/jarvis/cron-log-repository: recordCronRun
 * - @/server/jarvis/jobs/execution-router: incrementInngestStepUsage
 * - @/server/jarvis/rag/training-compiler: gatherTrainingSources, compileMasterDossierMarkdown,
 *   compileSftAndDpoDatasets, publishTrainingArtifacts
 *
 * @usedBy
 * - src/inngest/functions/index.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { inngest } from "@/inngest/client";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";
import {
  compileMasterDossierMarkdown,
  compileSftAndDpoDatasets,
  gatherTrainingSources,
  publishTrainingArtifacts,
} from "@/server/jarvis/rag/training-compiler";

export const selfTrainerFunction = inngest.createFunction(
  {
    id: "jarvis-living-self-trainer",
    retries: 2,
    triggers: [{ event: "jarvis/training.compile" }],
  },
  async ({ event, step }) => {
    const startMs = Date.now();
    const forceRun = Boolean((event.data as { forceRun?: boolean })?.forceRun);

    const sources = await step.run("gather-sources", async () => {
      await incrementInngestStepUsage(1);
      return gatherTrainingSources();
    });

    if (sources.paused && !forceRun) {
      await step.run("log-paused", async () => {
        await incrementInngestStepUsage(1);
        await recordCronRun({
          jobKey: "system:self_trainer",
          jobKind: "system",
          engine: "inngest",
          status: "skipped",
          summary: "Living Self-Training Compiler paused on /admin/schedules",
          latencyMs: Date.now() - startMs,
        });
      });
      return { skippedReason: "paused" };
    }

    const dossier = await step.run("compile-master-dossier", async () => {
      await incrementInngestStepUsage(1);
      return compileMasterDossierMarkdown(sources);
    });

    const datasets = await step.run("compile-sft-and-dpo", async () => {
      await incrementInngestStepUsage(1);
      return compileSftAndDpoDatasets(sources, dossier.dossierMarkdown);
    });

    const published = await step.run("publish-to-b2-and-cache", async () => {
      await incrementInngestStepUsage(1);
      return publishTrainingArtifacts({
        version: sources.nextVersion,
        dossierMarkdown: dossier.dossierMarkdown,
        dossierTokenCount: dossier.dossierTokenCount,
        sftJsonl: datasets.sftJsonl,
        sftExampleCount: datasets.sftExampleCount,
        dpoJsonl: datasets.dpoJsonl,
        dpoPairCount: datasets.dpoPairCount,
        engine: "inngest",
        latencyMs: Date.now() - startMs,
      });
    });

    return published;
  },
);
