/**
 * @file kernel-provider.ts
 * @description Kernel Browser typed REST client & `BrowserProviderAdapter`.
 *              Supports serverless `remote_exec` (`POST /browsers/{id}/playwright/execute`)
 *              for Inngest step-by-step execution without an always-on VM worker.
 *              Strictly sets `stealth: false` and never logs `live_view_url` or `cdp_ws_url`.
 *
 * @responsibilities
 * - Create headless/live Kernel browser sessions with named profile reuse when given.
 * - Execute scoped Playwright JS snippets server-side (`timeout_sec <= 35`).
 * - Close sessions reliably (`DELETE /browsers/{id}`).
 *
 * @dependencies
 * - ../kernel-secret-service: resolveKernelApiKey
 * - ./types
 *
 * @usedBy
 * - src/server/jarvis/browser/provider-router.ts
 * - src/inngest/functions/browser-apply.ts
 * - tests/jarvis-v10-browser-router.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { resolveKernelApiKey } from "../kernel-secret-service";
import type {
  BrowserProviderAdapter,
  BrowserRemoteExecInput,
  BrowserRemoteExecOutput,
  BrowserSessionCreateInput,
  BrowserSessionCreateOutput,
} from "./types";

const KERNEL_API_BASE = "https://api.onkernel.com";
export const KERNEL_MAX_EXEC_TIMEOUT_SEC = 35;

interface KernelClientDeps {
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
}

export function createKernelProviderAdapter(
  deps?: KernelClientDeps,
): BrowserProviderAdapter {
  const fetchFn = deps?.fetchImpl ?? fetch;

  async function getKey(): Promise<string> {
    const key = deps?.apiKey ?? (await resolveKernelApiKey());
    if (!key) {
      throw new Error("Kernel API key is not configured.");
    }
    return key;
  }

  return {
    capabilities: {
      id: "kernel",
      label: "Kernel Remote Exec",
      supportedModes: ["remote_exec", "cdp"],
      defaultMode: "remote_exec",
      serverlessCapable: true,
      indianIpCapable: false,
      estimatedCostPerMinuteMicros: 20_000, // ~$0.02/min
    },

    async isConfigured() {
      const k = deps?.apiKey ?? (await resolveKernelApiKey().catch(() => null));
      return Boolean(k);
    },

    async createSession(
      input: BrowserSessionCreateInput,
    ): Promise<BrowserSessionCreateOutput> {
      const apiKey = await getKey();
      const timeoutSeconds = Math.max(
        60,
        Math.min(1800, Math.round(input.timeoutSeconds ?? 600)),
      );

      const res = await fetchFn(`${KERNEL_API_BASE}/browsers`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          headless: false,
          stealth: false,
          timeout_seconds: timeoutSeconds,
          ...(input.profileName
            ? { profile: { name: input.profileName, save_changes: true } }
            : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const data = (await res.json().catch(() => null)) as {
        session_id?: string;
        id?: string;
        browser_live_view_url?: string;
        cdp_ws_url?: string;
        message?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        throw new Error(
          data?.message ||
            data?.error ||
            `Kernel createSession failed (HTTP ${res.status}).`,
        );
      }

      const externalSessionId = data?.session_id || data?.id;
      if (!externalSessionId) {
        throw new Error("Kernel createSession returned no session_id.");
      }

      return {
        externalSessionId,
        provider: "kernel",
        executionMode: "remote_exec",
        liveViewUrl: data?.browser_live_view_url ?? null,
        cdpWsUrl: data?.cdp_ws_url ?? null,
      };
    },

    async remoteExec(
      input: BrowserRemoteExecInput,
    ): Promise<BrowserRemoteExecOutput> {
      const apiKey = await getKey();
      const timeoutSec = Math.max(
        5,
        Math.min(
          KERNEL_MAX_EXEC_TIMEOUT_SEC,
          Math.round(input.timeoutSec ?? 30),
        ),
      );

      const res = await fetchFn(
        `${KERNEL_API_BASE}/browsers/${encodeURIComponent(input.externalSessionId)}/playwright/execute`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            code: input.code,
            timeout_sec: timeoutSec,
          }),
          signal: AbortSignal.timeout((timeoutSec + 5) * 1000),
        },
      );

      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        result?: unknown;
        stdout?: string;
        stderr?: string;
        error?: string;
      } | null;

      if (!res.ok || data?.success === false) {
        return {
          success: false,
          error:
            data?.error ||
            data?.stderr ||
            `Kernel remoteExec failed (HTTP ${res.status}).`,
          stdout: data?.stdout,
          stderr: data?.stderr,
        };
      }

      const resultObj =
        data?.result && typeof data.result === "object"
          ? (data.result as { screenshotBase64?: unknown })
          : null;

      return {
        success: true,
        result: data?.result,
        stdout: data?.stdout,
        stderr: data?.stderr,
        screenshotBase64:
          typeof resultObj?.screenshotBase64 === "string"
            ? resultObj.screenshotBase64
            : null,
      };
    },

    async stopSession(externalSessionId: string): Promise<void> {
      const apiKey = await getKey();
      await fetchFn(
        `${KERNEL_API_BASE}/browsers/${encodeURIComponent(externalSessionId)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(10_000),
        },
      ).catch(() => {});
    },
  };
}

export const kernelProviderAdapter = createKernelProviderAdapter();
