/**
 * @file kernel-secret-service.ts
 * @description AES-256-GCM secret management and connection verification for Kernel
 *              Browser (`kernel_api_key`). Kept strictly outside `AI_PROVIDERS`,
 *              `HOT_KEY_NAMES`, and `CachedProviderKeys`.
 *
 * @responsibilities
 * - Store, resolve, mask, and clear `kernel_api_key` via `ProviderSecret` (`KERNEL_API_KEY` env fallback).
 * - Verify Kernel API key live via `GET https://api.onkernel.com/browsers` without storing failed keys.
 *
 * @dependencies
 * - ./provider-secret-helpers
 *
 * @usedBy
 * - src/server/jarvis/browser/providers/kernel-provider.ts
 * - src/server/jarvis/browser/provider-router.ts
 * - src/app/api/admin/settings/kernel/route.ts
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

export const KERNEL_API_KEY_KIND = "kernel_api_key";
export const KERNEL_API_ENV_NAME = "KERNEL_API_KEY";

export async function resolveKernelApiKey(
  client?: BrowserSecretPrismaClient,
): Promise<string | null> {
  const res = await resolveBrowserProviderSecret(
    KERNEL_API_KEY_KIND,
    KERNEL_API_ENV_NAME,
    client,
  );
  return res.value;
}

export async function getKernelKeyStatus(
  client?: BrowserSecretPrismaClient,
): Promise<BrowserKeyStatusView> {
  const res = await resolveBrowserProviderSecret(
    KERNEL_API_KEY_KIND,
    KERNEL_API_ENV_NAME,
    client,
  );
  return {
    configured: Boolean(res.value),
    source: res.source,
    lastFour: res.lastFour,
    updatedAt: res.updatedAt ? res.updatedAt.toISOString() : null,
  };
}

export async function saveKernelApiKey(
  apiKey: string,
  client?: BrowserSecretPrismaClient,
) {
  return saveBrowserProviderSecret(KERNEL_API_KEY_KIND, apiKey, client);
}

export async function clearKernelApiKey(client?: BrowserSecretPrismaClient) {
  return clearBrowserProviderSecret(KERNEL_API_KEY_KIND, client);
}

export async function testKernelApiKey(options?: {
  apiKeyOverride?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; statusCode: number; detail: string }> {
  const apiKey =
    options?.apiKeyOverride?.trim() || (await resolveKernelApiKey());
  if (!apiKey) {
    return {
      ok: false,
      statusCode: 0,
      detail: "Kernel API key is not configured.",
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn("https://api.onkernel.com/browsers", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) {
      return {
        ok: true,
        statusCode: res.status,
        detail: "Kernel API verified (browsers endpoint reachable).",
      };
    }

    return {
      ok: false,
      statusCode: res.status,
      detail: `Kernel API rejected key (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      detail:
        err instanceof Error ? err.message : "Kernel API connection failed.",
    };
  }
}
