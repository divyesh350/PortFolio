/**
 * @file api-client.ts
 * @description Centralized typed JSON fetch helpers for `/admin/**` client views,
 *              standardizing `no-store` caching, AbortSignal forwarding, and
 *              user-safe error message extraction (`detail` -> `error` -> HTTP fallback).
 *
 * @responsibilities
 * - Execute typed GET requests via `apiFetchJson<T>`.
 * - Execute typed POST/PATCH/DELETE mutations via `apiMutateJson<T>`.
 * - Raise typed `ApiClientError` preserving HTTP status codes for UI handling.
 *
 * @dependencies
 * - None (native Fetch API)
 *
 * @usedBy
 * - src/components/admin/brain/failures-inbox.tsx
 * - src/components/admin/browser/BrowserUsageCard.tsx
 * - src/components/admin/settings/browser-provider-key-card.tsx
 * - src/components/admin/settings/browser-logins-dashboard.tsx
 * - src/components/admin/usage/UsageObservabilityDashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  const json = (await res.json().catch(() => null)) as {
    detail?: string;
    error?: string;
    message?: string;
  } | null;
  return (
    json?.detail ||
    json?.error ||
    json?.message ||
    `Request failed (HTTP ${res.status})`
  );
}

/**
 * Fetches JSON from an internal API route with `no-store` and typed errors.
 */
export async function apiFetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
  });
  if (!res.ok) {
    throw new ApiClientError(await parseErrorMessage(res), res.status);
  }
  return (await res.json()) as T;
}

/**
 * Sends a typed JSON mutation (`POST`, `PATCH`, `PUT`, `DELETE`) and checks `res.ok`.
 */
export async function apiMutateJson<T>(
  url: string,
  body?: unknown,
  method: "POST" | "PATCH" | "PUT" | "DELETE" = "POST",
): Promise<T> {
  return apiFetchJson<T>(url, {
    method,
    headers:
      body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
