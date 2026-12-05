/**
 * @file anchor-provider.ts
 * @description Anchor Browser REST client & CDP `BrowserProviderAdapter`.
 *              Used as secondary CDP fallback when Anchor free-tier sessions are
 *              available (requires external/VM CDP worker; live view URL stays Redis-only).
 *
 * @responsibilities
 * - Provision Anchor session and retrieve CDP endpoint + live view URL safely.
 * - Clean up Anchor browser sessions on stop/error.
 *
 * @dependencies
 * - ../anchor-secret-service: resolveAnchorApiKey
 * - ./types
 *
 * @usedBy
 * - src/server/jarvis/browser/provider-router.ts
 * - tests/jarvis-v10-browser-router.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { resolveAnchorApiKey } from "../anchor-secret-service";
import type {
  BrowserProviderAdapter,
  BrowserSessionCreateInput,
  BrowserSessionCreateOutput,
} from "./types";

const ANCHOR_API_BASE = "https://api.anchorbrowser.io";

interface AnchorClientDeps {
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
}

export function createAnchorProviderAdapter(
  deps?: AnchorClientDeps,
): BrowserProviderAdapter {
  const fetchFn = deps?.fetchImpl ?? fetch;

  async function getKey(): Promise<string> {
    const key = deps?.apiKey ?? (await resolveAnchorApiKey());
    if (!key) {
      throw new Error("Anchor API key is not configured.");
    }
    return key;
  }

  return {
    capabilities: {
      id: "anchor",
      label: "Anchor Browser (CDP)",
      supportedModes: ["cdp"],
      defaultMode: "cdp",
      serverlessCapable: false,
      indianIpCapable: false,
      estimatedCostPerMinuteMicros: 15_000,
    },

    async isConfigured() {
      const k = deps?.apiKey ?? (await resolveAnchorApiKey().catch(() => null));
      return Boolean(k);
    },

    async createSession(
      input: BrowserSessionCreateInput,
    ): Promise<BrowserSessionCreateOutput> {
      const apiKey = await getKey();
      const maxDuration = Math.max(
        2,
        Math.min(20, Math.round((input.timeoutSeconds ?? 600) / 60)),
      );

      const res = await fetchFn(`${ANCHOR_API_BASE}/v1/sessions`, {
        method: "POST",
        headers: {
          "anchor-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          session: {
            timeout: { max_duration: maxDuration, idle_timeout: 5 },
          },
          browser: {
            ...(input.profileName
              ? { profile: { name: input.profileName, persist: true } }
              : {}),
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const payload = (await res.json().catch(() => null)) as {
        data?: {
          id?: string;
          cdp_url?: string;
          live_view_url?: string;
        };
        id?: string;
        cdp_url?: string;
        live_view_url?: string;
        error?: string;
      } | null;

      const sessionObj = payload?.data ?? payload;
      if (!res.ok || !sessionObj?.id) {
        throw new Error(
          payload?.error || `Anchor createSession failed (HTTP ${res.status}).`,
        );
      }

      return {
        externalSessionId: sessionObj.id,
        provider: "anchor",
        executionMode: "cdp",
        liveViewUrl: sessionObj.live_view_url ?? null,
        cdpWsUrl: sessionObj.cdp_url ?? null,
      };
    },

    async stopSession(externalSessionId: string): Promise<void> {
      const apiKey = await getKey();
      await fetchFn(
        `${ANCHOR_API_BASE}/v1/sessions/${encodeURIComponent(externalSessionId)}`,
        {
          method: "DELETE",
          headers: { "anchor-api-key": apiKey },
          signal: AbortSignal.timeout(10_000),
        },
      ).catch(() => {});
    },
  };
}

export const anchorProviderAdapter = createAnchorProviderAdapter();
