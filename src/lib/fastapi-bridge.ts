/**
 * @file fastapi-bridge.ts
 * @description Server-side HTTP bridge from Next.js 16 Thin Frontend to FastAPI JARVIS v11 backend.
 *              Forwards the `portfolio_admin_session` cookie when running behind Caddy / Docker
 *              with `FASTAPI_INTERNAL_URL` set (e.g. `http://api:8000`).
 *
 * @responsibilities
 * - Detect whether FastAPI backend routing is active via `FASTAPI_INTERNAL_URL`.
 * - Forward session cookies safely in Server Components with `cache: "no-store"`.
 *
 * @dependencies
 * - next/headers: cookies
 *
 * @author Divyesh
 * @created 2026-12-07
 */

import { cookies } from "next/headers";

const SESSION_COOKIE = "portfolio_admin_session";

export function getFastApiBaseUrl(): string | null {
  const raw = process.env.FASTAPI_INTERNAL_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

export async function fetchFastApiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const baseUrl = getFastApiBaseUrl();
  if (!baseUrl) {
    throw new Error("FASTAPI_INTERNAL_URL is not configured.");
  }

  const headers = new Headers(init.headers);
  if (!headers.has("cookie")) {
    try {
      const store = await cookies();
      const token = store.get(SESSION_COOKIE)?.value;
      if (token) {
        headers.set("cookie", `${SESSION_COOKIE}=${token}`);
      }
    } catch {
      // Outside request context (e.g. build-time static render)
    }
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
    cache: "no-store",
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `FastAPI ${init.method ?? "GET"} ${path} failed (${response.status}): ${body.slice(0, 200)}`,
    );
  }

  return (await response.json()) as T;
}
