/**
 * @file browser-login-health.ts
 * @description Daily scheduled Inngest function (`0 1 * * *` UTC / 06:30 IST) and
 *              event-driven handler (`jarvis/browser.login_health`) sweeping expired
 *              24h Session Vault entries and checking portal login health.
 *
 * @dependencies
 * - @/inngest/client: inngest
 * - @/server/jarvis/browser/login-health-service: runBrowserLoginHealthSweep
 * - @/server/jarvis/cron-log-repository: recordCronRun
 * - @/server/jarvis/jobs/execution-router: incrementInngestStepUsage
 *
 * @usedBy
 * - src/inngest/functions/index.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { inngest } from "@/inngest/client";
import { runBrowserLoginHealthSweep } from "@/server/jarvis/browser/login-health-service";
import { recordCronRun } from "@/server/jarvis/cron-log-repository";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";

export const browserLoginHealthFunction = inngest.createFunction(
  {
    id: "jarvis-browser-login-health",
    retries: 1,
    triggers: [{ cron: "0 1 * * *" }, { event: "jarvis/browser.login_health" }],
  },
  async ({ step }) => {
    const startMs = Date.now();
    const res = await step.run("sweep-and-verify-logins", async () => {
      await incrementInngestStepUsage(1);
      return runBrowserLoginHealthSweep();
    });

    await step.run("record-cron-log", async () => {
      await incrementInngestStepUsage(1);
      await recordCronRun({
        jobKey: "system:browser_login_health",
        jobKind: "system",
        engine: "inngest",
        status: "ok",
        summary: `swept=${res.expiredVaults}, checked=${res.checkedSites.length}, expired=${res.expiredSites.join(",") || "none"}`,
        latencyMs: Date.now() - startMs,
      });
    });

    return res;
  },
);
