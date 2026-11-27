/**
 * @file index.ts
 * @description Local MacBook Career Page Auto-Apply Runner entrypoint (`pnpm jarvis:apply`).
 *              Polls Divyesh's Vercel `/api/jarvis/jobs/runner/queue`, verifies every URL
 *              against banned aggregator guards, drives local Chrome via Stagehand 4.4,
 *              and uploads confirmation + compressed JPEG proof screenshots back to Neon.
 *
 * @usage
 *   PORTFOLIO_APP_URL="https://divyesh.dev" \
 *   JOB_RUNNER_TOKEN="jvr_..." \
 *   pnpm jarvis:apply
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { runStagehandCareerApplication } from "./ats-applicator.js";
import { assertAllowedCareerPageUrl } from "./domain-guard.js";
import { RunnerApiClient } from "./runner-client.js";

const DEFAULT_MAC_CHROME_PATH =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

async function main() {
  const baseUrl =
    process.env.PORTFOLIO_APP_URL?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    "http://localhost:3000";
  const token = process.env.JOB_RUNNER_TOKEN?.trim();

  if (!token) {
    console.error(
      "[JARVIS Job Runner] ERROR: Missing JOB_RUNNER_TOKEN environment variable.\n" +
        "Generate one on /admin/settings -> MacBook Job Runner, then run:\n" +
        'PORTFOLIO_APP_URL="..." JOB_RUNNER_TOKEN="jvr_..." pnpm jarvis:apply',
    );
    process.exit(1);
  }

  const dryRun = process.argv.includes("--dry-run");
  const chromePath =
    process.env.STAGEHAND_CHROME_PATH?.trim() || DEFAULT_MAC_CHROME_PATH;
  const userDataDir = process.env.STAGEHAND_USER_DATA_DIR?.trim() || undefined;

  const client = new RunnerApiClient(baseUrl, token);
  console.log(
    `[JARVIS Job Runner] Checking approved career-page queue on ${baseUrl}${dryRun ? " (DRY RUN)" : ""}...`,
  );

  const queue = await client.fetchApprovedQueue();
  if (queue.rejectedByPolicy.length > 0) {
    console.warn(
      `[Domain Guard] Server refused ${queue.rejectedByPolicy.length} item(s):`,
      queue.rejectedByPolicy,
    );
  }

  if (queue.jobs.length === 0) {
    console.log(
      "[JARVIS Job Runner] No jobs currently marked approved_to_apply. Exiting cleanly.",
    );
    return;
  }

  let resumePdfPath: string | null = null;
  if (queue.resume?.downloadPath) {
    resumePdfPath = await client
      .downloadResumePdfToTemp(queue.resume.downloadPath)
      .catch(() => null);
  }

  for (const job of queue.jobs) {
    console.log(
      `\n[Runner] Processing ${job.role} at ${job.company} (${job.atsPlatform ?? "direct"}): ${job.sourceUrl}`,
    );

    try {
      assertAllowedCareerPageUrl(job.sourceUrl);
    } catch (policyErr) {
      const reason =
        policyErr instanceof Error
          ? policyErr.message
          : "Blocked by domain guard";
      console.warn(`[Domain Guard] Skipping ${job.id}: ${reason}`);
      await client.reportStatus(job.id, {
        applyStatus: "failed",
        applyNotes: reason,
      });
      continue;
    }

    await client.reportStatus(job.id, {
      applyStatus: "applying",
      applyNotes: "Local MacBook Stagehand runner started Chrome session.",
    });

    const result = await runStagehandCareerApplication({
      job,
      resumePdfPath,
      resumeSummaryText: queue.resume?.summaryText ?? "",
      chromeExecutablePath: chromePath,
      userDataDir,
      dryRun,
    });

    console.log(
      `[Runner] Completed ${job.company} -> ${result.outcome}: ${result.notes}`,
    );
    await client.reportStatus(job.id, {
      applyStatus: result.outcome,
      applyNotes: result.notes,
      confirmationId: result.confirmationId,
      proofScreenshotBase64: result.proofScreenshotBase64,
    });
  }
}

main().catch((err) => {
  console.error("[JARVIS Job Runner] Fatal error:", err);
  process.exit(1);
});
