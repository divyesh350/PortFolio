/**
 * @file fastapi-bridge.ts
 * @description Server-side HTTP bridge from Next.js to FastAPI backend.
 *              Forwards session cookies, host headers, and Set-Cookie/Location responses.
 */

import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

export const SESSION_COOKIE = "portfolio_admin_session";
export const TENANT_SESSION_COOKIE = "__Host-jv_t";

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
      const cookieParts: string[] = [];
      const tenantToken = store.get(TENANT_SESSION_COOKIE)?.value;
      if (tenantToken) {
        cookieParts.push(`${TENANT_SESSION_COOKIE}=${tenantToken}`);
      }
      const token = store.get(SESSION_COOKIE)?.value;
      if (token) {
        cookieParts.push(`${SESSION_COOKIE}=${token}`);
      }
      if (cookieParts.length > 0) {
        headers.set("cookie", cookieParts.join("; "));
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

/**
 * Transparently proxies an incoming NextRequest to FastAPI, preserving HTTP status,
 * Location redirects, body, and all Set-Cookie headers.
 */
export async function proxyRequestToFastApi(
  request: NextRequest,
  targetPath: string,
): Promise<NextResponse> {
  const baseUrl = getFastApiBaseUrl();
  if (!baseUrl) {
    return NextResponse.json(
      { error: "FASTAPI_INTERNAL_URL is not configured." },
      { status: 503 },
    );
  }

  const headers = new Headers();
  for (const name of [
    "cookie",
    "content-type",
    "accept",
    "authorization",
    "referer",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-idempotency-key",
    "idempotency-key",
    "x-client-turn-id",
    "last-event-id",
    "host",
  ]) {
    const value = request.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }

  if (!headers.has("x-forwarded-host")) {
    const reqHost = request.headers.get("host");
    if (reqHost) headers.set("x-forwarded-host", reqHost);
  }
  if (!headers.has("x-forwarded-proto")) {
    headers.set("x-forwarded-proto", request.nextUrl.protocol.replace(":", ""));
  }

  const method = request.method.toUpperCase();
  const body =
    method === "GET" || method === "HEAD"
      ? undefined
      : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}${targetPath}`, {
      method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
      signal: request.signal,
    });
  } catch (err) {
    if (
      request.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      return NextResponse.json({ cancelled: true }, { status: 499 });
    }
    throw err;
  }

  const responseHeaders = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) responseHeaders.set("content-type", contentType);

  const location = upstream.headers.get("location");
  if (location) responseHeaders.set("location", location);

  for (const headerName of [
    "x-voice-provider",
    "x-voice-engine",
    "x-voice-model",
    "x-voice-latency-ms",
    "x-voice-fallback-count",
    "x-voice-cached",
    "x-voice-trace-id",
  ]) {
    const val = upstream.headers.get(headerName);
    if (val) responseHeaders.set(headerName, val);
  }

  const setCookies =
    typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : [];
  for (const cookieValue of setCookies) {
    responseHeaders.append("set-cookie", cookieValue);
  }

  if (upstream.status >= 300 && upstream.status < 400 && location) {
    return new NextResponse(null, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  if (
    (contentType?.includes("text/event-stream") ||
      contentType?.startsWith("video/mp4")) &&
    upstream.body
  ) {
    responseHeaders.set("cache-control", "private, no-store, no-transform");
    responseHeaders.set("x-accel-buffering", "no");
    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  const upstreamBody = await upstream.arrayBuffer();
  return new NextResponse(upstreamBody, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

/**
 * Build standard Next.js App Router HTTP handlers that forward `/api/<prefix>/[...path]`
 * directly to the FastAPI backend.
 */
export function createFastApiCatchAllHandlers(prefix: string) {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");

  async function forward(
    request: NextRequest,
    context: { params: Promise<{ path?: string[] }> },
  ) {
    const resolved = await context.params;
    const segments = resolved.path ?? [];
    const suffix = segments.length > 0 ? `/${segments.join("/")}` : "";
    return proxyRequestToFastApi(
      request,
      `/api/${normalizedPrefix}${suffix}${request.nextUrl.search}`,
    );
  }

  return {
    GET: forward,
    POST: forward,
    PATCH: forward,
    PUT: forward,
    DELETE: forward,
  };
}

// Admin CMS specific helpers
export async function fetchAdminCmsJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/admin${path}`, init);
}

export async function fetchJarvisJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/jarvis${path}`, init);
}

export async function fetchLifeOsJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/life-os${path}`, init);
}

export async function fetchBrowserJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/browser${path}`, init);
}

export async function fetchObsidianJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/obsidian${path}`, init);
}

export async function fetchTelegramJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/telegram${path}`, init);
}

export async function fetchRecruiterJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/recruiter${path}`, init);
}

export async function fetchVoiceJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/voice${path}`, init);
}

export async function fetchSettingsJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return fetchFastApiJson<T>(`/api/settings${path}`, init);
}
