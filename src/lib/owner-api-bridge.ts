/**
 * Server-side bridge to owner_api (:8001) from HQ host.
 */

import { cookies } from "next/headers";
import { OWNER_SESSION_COOKIE } from "@/proxy";

export function getOwnerApiBaseUrl(): string | null {
  const direct = process.env.OWNER_API_INTERNAL_URL?.trim();
  if (direct) return direct.replace(/\/+$/, "");
  const fallback = process.env.FASTAPI_INTERNAL_URL?.trim();
  if (!fallback) return null;
  return fallback.replace(":8000", ":8001").replace(/\/+$/, "");
}

export async function fetchOwnerApiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const baseUrl = getOwnerApiBaseUrl();
  if (!baseUrl) {
    throw new Error("OWNER_API_INTERNAL_URL is not configured.");
  }

  const headers = new Headers(init.headers);
  if (!headers.has("cookie")) {
    try {
      const store = await cookies();
      const token = store.get(OWNER_SESSION_COOKIE)?.value;
      if (token) {
        headers.set("cookie", `${OWNER_SESSION_COOKIE}=${token}`);
      }
    } catch {
      // build-time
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
      `Owner API ${init.method ?? "GET"} ${path} failed (${response.status}): ${body.slice(0, 200)}`,
    );
  }

  return (await response.json()) as T;
}
