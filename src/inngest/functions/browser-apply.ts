/**
 * @file browser-apply.ts
 * @description Serverless Kernel `remote_exec` step-memoized Inngest workflow
 *              (`jarvis/browser.apply`). Executes portal login-restore -> fill ->
 *              screenshot review pause -> human submit approval -> proof capture -> close,
 *              keeping live view URLs strictly in Redis and recording cost/latency.
 *
 * @responsibilities
 * - Load BrowserSession + Vault cookies / SiteConnection.
 * - Provision Kernel browser session (`stealth: false`) and save `liveViewUrl` in Redis only.
 * - Execute bounded `remote_exec` steps (`timeout_sec <= 35`).
 * - Pause in `review` for explicit human submit approval (except LinkedIn assist-only).
 * - Capture JPEG proof to Backblaze B2, close Kernel browser cleanly, and record cost.
 *
 * @dependencies
 * - @/inngest/client: inngest
 * - @/server/db/prisma: getPrisma
 * - @/server/jarvis/jobs/execution-router: incrementInngestStepUsage
 * - @/server/jarvis/browser/providers/kernel-provider: kernelProviderAdapter
 * - @/server/jarvis/browser/provider-router: recordBrowserProviderOutcome
 * - @/server/jarvis/browser/session-service: reportWorkerEvent
 *
 * @usedBy
 * - src/inngest/functions/index.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { inngest } from "@/inngest/client";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "@/server/jarvis/circuit-breaker";
import { incrementInngestStepUsage } from "@/server/jarvis/jobs/execution-router";
import { recordBrowserProviderOutcome } from "@/server/jarvis/browser/provider-router";
import type { BrowserSiteId } from "@/server/jarvis/browser/constants";
import { kernelProviderAdapter } from "@/server/jarvis/browser/providers/kernel-provider";
import {
  buildPortalFillCode,
  buildPortalSubmitCode,
} from "@/server/jarvis/browser/remote-playbooks";
import { applyWorkerEvent } from "@/server/jarvis/browser/session-service";

export const browserApplyFunction = inngest.createFunction(
  {
    id: "jarvis-browser-remote-apply",
    retries: 1,
    triggers: [{ event: "jarvis/browser.apply" }],
  },
  async ({ event, step }) => {
    const sessionId = String(
      (event.data as { sessionId?: string })?.sessionId || "",
    );
    if (!sessionId) return { skipped: "missing_sessionId" };
    const startedMs = Date.now();

    const sessionMeta = await step.run("load-session-and-vault", async () => {
      await incrementInngestStepUsage(1);
      const prisma = getPrisma();
      const session = await prisma.browserSession.findUnique({
        where: { id: sessionId },
      });
      if (!session || !session.sourceUrl) return null;

      let cookiesJson = "[]";
      try {
        const vault = await prisma.sessionVaultEntry.findFirst({
          where: {
            site: session.site,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: "desc" },
        });
        if (vault) {
          const { decryptSecret } =
            await import("@/server/crypto/provider-encryption");
          cookiesJson = decryptSecret({
            ciphertext: vault.encryptedPayload,
            iv: vault.iv,
            authTag: vault.authTag,
          });
        }
      } catch {
        cookiesJson = "[]";
      }

      return {
        id: session.id,
        site: session.site,
        mode: session.mode,
        sourceUrl: session.sourceUrl,
        profileName: session.profileName,
        cookiesJson,
      };
    });

    if (!sessionMeta) {
      return { skipped: "session_not_found_or_missing_url" };
    }

    const created = await step.run("kernel-create-session", async () => {
      await incrementInngestStepUsage(1);
      const out = await kernelProviderAdapter.createSession!({
        site: sessionMeta.site,
        profileName: sessionMeta.profileName,
        timeoutSeconds: 600,
      });

      const prisma = getPrisma();
      await prisma.browserSession.update({
        where: { id: sessionId },
        data: { externalSessionId: out.externalSessionId },
      });

      // Keep liveViewUrl strictly in Redis — never pass it out of this step or log it
      await applyWorkerEvent({
        sessionId,
        status: "connecting",
        step: "Kernel session connected.",
        ...(out.liveViewUrl ? { liveURL: out.liveViewUrl } : {}),
      });

      return { externalSessionId: out.externalSessionId };
    });

    const fillOutcome = await step.run("kernel-remote-fill", async () => {
      await incrementInngestStepUsage(1);
      await applyWorkerEvent({
        sessionId,
        status: "filling",
        step: `Opening ${sessionMeta.site} application page.`,
      });

      const execOut = await kernelProviderAdapter.remoteExec!({
        externalSessionId: created.externalSessionId,
        code: buildPortalFillCode({
          site: sessionMeta.site as BrowserSiteId,
          sourceUrl: sessionMeta.sourceUrl,
          cookiesJson: sessionMeta.cookiesJson,
        }),
        timeoutSec: 30,
      });

      if (!execOut.success) {
        await applyWorkerEvent({
          sessionId,
          status: "failed",
          errorKind: "playwright",
          step: execOut.error || "Remote fill step failed.",
        });
        return { ok: false };
      }

      await applyWorkerEvent({
        sessionId,
        status: sessionMeta.site === "linkedin" ? "needs_human" : "review",
        stage:
          sessionMeta.site === "linkedin" ? "assist_ready" : "review_ready",
        step:
          sessionMeta.site === "linkedin"
            ? "LinkedIn page open for manual assist."
            : "Form ready — approve submission to continue.",
        ...(execOut.screenshotBase64
          ? { screenshotBase64: execOut.screenshotBase64 }
          : {}),
      });
      return { ok: true };
    });

    if (!fillOutcome.ok || sessionMeta.site === "linkedin") {
      if (!fillOutcome.ok) {
        await step.run("kernel-cleanup-failed", async () => {
          await incrementInngestStepUsage(1);
          await kernelProviderAdapter.stopSession!(created.externalSessionId);
          await recordBrowserProviderOutcome({
            provider: "kernel",
            executionMode: "remote_exec",
            ok: false,
            latencyMs: Date.now() - startedMs,
            costMicros: 20_000,
            errorMessage: "remote_fill_failed",
          });
        });
      }
      return { sessionId, status: fillOutcome.ok ? "needs_human" : "failed" };
    }

    const approvalEvent = await step.waitForEvent("wait-submit-approval", {
      event: "jarvis/browser.submit_approved",
      match: "data.sessionId",
      timeout: "10m",
    });

    if (!approvalEvent) {
      await step.run("kernel-cleanup-timeout", async () => {
        await incrementInngestStepUsage(1);
        await kernelProviderAdapter.stopSession!(created.externalSessionId);
        await applyWorkerEvent({
          sessionId,
          status: "expired",
          errorKind: "timeout",
          step: "Timed out waiting for submit approval.",
        });
        await recordBrowserProviderOutcome({
          provider: "kernel",
          executionMode: "remote_exec",
          ok: true,
          latencyMs: Date.now() - startedMs,
          costMicros: 50_000,
        });
      });
      return { sessionId, status: "expired" };
    }

    await step.run("kernel-remote-submit", async () => {
      await incrementInngestStepUsage(1);
      const execOut = await kernelProviderAdapter.remoteExec!({
        externalSessionId: created.externalSessionId,
        code: buildPortalSubmitCode(sessionMeta.site as BrowserSiteId),
        timeoutSec: 30,
      });

      await applyWorkerEvent({
        sessionId,
        status: execOut.success ? "submitted" : "failed",
        stage: execOut.success ? "submitted" : "submit_failed",
        step: execOut.success
          ? "Application submitted cleanly."
          : execOut.error || "Submission click failed.",
        ...(execOut.screenshotBase64
          ? { screenshotBase64: execOut.screenshotBase64 }
          : {}),
      });

      await kernelProviderAdapter.stopSession!(created.externalSessionId);
      const elapsedMin = Math.max(
        1,
        Math.ceil((Date.now() - startedMs) / 60_000),
      );
      await recordBrowserProviderOutcome({
        provider: "kernel",
        executionMode: "remote_exec",
        ok: execOut.success,
        latencyMs: Date.now() - startedMs,
        costMicros: elapsedMin * 20_000,
        errorMessage: execOut.error,
      });
      const redis = await getUpstashRedisClient().catch(() => null);
      if (redis) {
        await redis.del(`jarvis:browser:live-url:${sessionId}`).catch(() => {});
      }
    });

    return { sessionId, status: "completed" };
  },
);
