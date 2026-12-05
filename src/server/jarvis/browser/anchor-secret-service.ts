/**
 * @file anchor-secret-service.ts
 * @description AES-256-GCM secret management and connection verification for Anchor Browser
 *              (`anchor_api_key`). Strictly isolated from `AI_PROVIDERS`, `HOT_KEY_NAMES`,
 *              and `CachedProviderKeys`.
 *
 * @responsibilities
 * - Store, resolve, mask, and clear `anchor_api_key` via `ProviderSecret` (`ANCHOR_API_KEY` env fallback).
 * - Verify Anchor API key via `GET https://api.anchorbrowser.io/v1/sessions` without storing failed keys.
 *
 * @dependencies
 * - ./provider-secret-helpers
 *
 * @usedBy
 * - src/server/jarvis/browser/providers/anchor-provider.ts
 * - src/server/jarvis/browser/provider-router.ts
 * - src/app/api/admin/settings/anchor/route.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import {
  clearBrowserProviderSecret,
  resolveBrowserProviderSecret,
  saveBrowserProviderSecret,
  type BrowserKeyStatusView,
  type BrowserSecretPrismaClient,
} from "./provider-secret-helpers";

export const ANCHOR_API_KEY_KIND = "anchor_api_key";
export const ANCHOR_API_ENV_NAME = "ANCHOR_API_KEY";

export async function resolveAnchorApiKey(
  client?: BrowserSecretPrismaClient,
): Promise<string | null> {
  const res = await resolveBrowserProviderSecret(
    ANCHOR_API_KEY_KIND,
    ANCHOR_API_ENV_NAME,
    client,
  );
  return res.value;
}

export async function getAnchorKeyStatus(
  client?: BrowserSecretPrismaClient,
): Promise<BrowserKeyStatusView> {
  const res = await resolveBrowserProviderSecret(
    ANCHOR_API_KEY_KIND,
    ANCHOR_API_ENV_NAME,
    client,
  );
  return {
    configured: Boolean(res.value),
    source: res.source,
    lastFour: res.lastFour,
    updatedAt: res.updatedAt ? res.updatedAt.toISOString() : null,
  };
}

export async function saveAnchorApiKey(
  apiKey: string,
  client?: BrowserSecretPrismaClient,
) {
  return saveBrowserProviderSecret(ANCHOR_API_KEY_KIND, apiKey, client);
}

export async function clearAnchorApiKey(client?: BrowserSecretPrismaClient) {
  return clearBrowserProviderSecret(ANCHOR_API_KEY_KIND, client);
}

export async function testAnchorApiKey(options?: {
  apiKeyOverride?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; statusCode: number; detail: string }> {
  const apiKey =
    options?.apiKeyOverride?.trim() || (await resolveAnchorApiKey());
  if (!apiKey) {
    return {
      ok: false,
      statusCode: 0,
      detail: "Anchor API key is not configured.",
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn("https://api.anchorbrowser.io/v1/sessions", {
      method: "GET",
      headers: {
        "anchor-api-key": apiKey,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) {
      return {
        ok: true,
        statusCode: res.status,
        detail: "Anchor Browser API verified (CDP session API reachable).",
      };
    }

    return {
      ok: false,
      statusCode: res.status,
      detail: `Anchor API rejected key (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      detail:
        err instanceof Error ? err.message : "Anchor API connection failed.",
    };
  }
}
