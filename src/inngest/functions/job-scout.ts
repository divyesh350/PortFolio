/**
 * @file job-scout.ts
 * @description Step-memoized Inngest workflow for Daily Career-Page Job Scout (`jarvis/jobs.scout`).
 *              Each step runs under <12s and retries independently, never storing API keys in step state.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { inngest } from "@/inngest/client";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";
import {
  discoverCareerCandidateUrls,
  loadJobScoutContext,
  notifyJobScoutShortlist,
  scrapeScoreAndQueueCandidate,
} from "@/server/jarvis/jobs/job-scout";
import { resolveProviderKey } from "@/server/jarvis/provider-secret-service";

export const jobScoutFunction = inngest.createFunction(
  {
    id: "jarvis-career-job-scout",
    retries: 2,
    triggers: [{ event: "jarvis/jobs.scout" }],
  },
  async ({ event, step }) => {
    const startMs = Date.now();
    const forceRun = Boolean((event.data as { forceRun?: boolean })?.forceRun);

    const context = await step.run("load-context", async () => {
      await incrementInngestStepUsage(1);
      const loaded = await loadJobScoutContext({ forceRun });
      return {
        config: loaded.config,
        resumeSummary: loaded.resumeSummary,
        masterDossier: loaded.masterDossier,
        paused: loaded.paused,
        hasGeminiKey: Boolean(loaded.geminiKey),
      };
    });

    if (context.paused) {
      await step.run("log-paused", async () => {
        await incrementInngestStepUsage(1);
        await recordCronRun({
          jobKey: "system:job_scout",
          jobKind: "system",
          engine: "inngest",
          status: "skipped",
          summary: "Job Scout paused on /admin/schedules",
          latencyMs: Date.now() - startMs,
        });
      });
      return { skippedReason: "paused" };
    }

    if (!context.hasGeminiKey) {
      await step.run("log-missing-key", async () => {
        await incrementInngestStepUsage(1);
        await recordCronRun({
          jobKey: "system:job_scout",
          jobKind: "system",
          engine: "inngest",
          status: "skipped",
          summary: "Skipped: GEMINI_API_KEY missing",
          latencyMs: Date.now() - startMs,
        });
      });
      return { skippedReason: "missing_gemini_key" };
    }

    const discovery = await step.run("discover-urls", async () => {
      await incrementInngestStepUsage(1);
      return discoverCareerCandidateUrls(context.config);
    });

    const candidates = discovery.unseenCandidates.slice(
      0,
      Math.min(context.config.dailyMaxQueued * 2, 16),
    );
    const queuedJobs: Array<{
      id: string;
      company: string;
      role: string;
      matchScore: number;
      atsPlatform: string;
      sourceUrl: string;
    }> = [];
    let inspectedCount = 0;

    for (let i = 0; i < candidates.length; i++) {
      if (queuedJobs.length >= context.config.dailyMaxQueued) break;
      const candidate = candidates[i]!;
      inspectedCount++;

      const stepResult = await step.run(`score-jd-${i}`, async () => {
        await incrementInngestStepUsage(1);
        const geminiKey = await resolveProviderKey("gemini");
        if (!geminiKey) {
          throw new Error("GEMINI_API_KEY missing during JD scoring step.");
        }
        return scrapeScoreAndQueueCandidate(candidate, {
          config: context.config,
          resumeSummary: context.resumeSummary,
          masterDossier: context.masterDossier,
          geminiKey,
        });
      });

      if (stepResult.outcome === "queued" && stepResult.queuedJob) {
        queuedJobs.push(stepResult.queuedJob);
      }
    }

    await step.run("notify-telegram", async () => {
      await incrementInngestStepUsage(1);
      await notifyJobScoutShortlist(queuedJobs);
      await recordCronRun({
        jobKey: "system:job_scout",
        jobKind: "system",
        engine: "inngest",
        status: "ok",
        summary: `Queued ${queuedJobs.length} matches (inspected=${inspectedCount}, blocked=${discovery.rejectedPolicyCount}, deduped=${discovery.skippedDuplicateCount})`,
        latencyMs: Date.now() - startMs,
      });
    });

    return {
      queuedCount: queuedJobs.length,
      inspectedCount,
      rejectedPolicyCount: discovery.rejectedPolicyCount,
      skippedDuplicateCount: discovery.skippedDuplicateCount,
    };
  },
);
