/**
 * @file api-helpers.ts
 * @description Shared session guard, JSON response builder, and error-mapping helpers
 *              for all `/api/admin/life-os/*` Next.js Route Handlers.
 *
 * @responsibilities
 * - Enforce `requireAdminSession()` uniformly and return HTTP 401 when unauthenticated.
 * - Map `LifeOsError`, `ZodError`, and Prisma unique/not-found errors to clean JSON codes.
 * - Attach `Cache-Control: no-store` headers on Life OS API responses.
 *
 * @dependencies
 * - next/server: NextResponse
 * - zod: ZodError
 * - @/lib/fastapi-bridge: fetchFastApiJson, getFastApiBaseUrl
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/life-os/life-os-service.ts: LifeOsError
 *
 * @usedBy
 * - src/app/api/admin/life-os/*
 * - src/app/api/admin/preferences/apply-profile/*
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { type NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import { LifeOsError } from "./life-os-service";

export function jsonNoStore(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function requireLifeOsAdmin(): Promise<NextResponse | null> {
  try {
    await requireAdminSession();
    return null;
  } catch {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }
}

export function handleLifeOsError(
  err: unknown,
  contextLabel: string,
): NextResponse {
  if (err instanceof LifeOsError) {
    return jsonNoStore({ error: err.message, code: err.code }, err.status);
  }

  if (err instanceof ZodError) {
    return jsonNoStore(
      { error: err.issues[0]?.message ?? "Invalid request payload." },
      400,
    );
  }

  if (err && typeof err === "object" && "code" in err) {
    const code = String((err as { code?: unknown }).code ?? "");
    if (code === "P2002") {
      return jsonNoStore(
        { error: "An entry with that name or slug already exists." },
        409,
      );
    }
    if (code === "P2025") {
      return jsonNoStore({ error: "Record not found." }, 404);
    }
  }

  console.error(`[${contextLabel}] Failed:`, err);
  return jsonNoStore({ error: "Request failed. Please try again." }, 500);
}

export interface FastApiProxyOptions {
  path: string;
  contextLabel: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  req?: NextRequest;
  forwardJsonBody?: boolean;
  fallbackWhenUnconfigured?: unknown;
  unconfiguredMessage?: string;
}

/**
 * Authenticates admin access, verifies `FASTAPI_INTERNAL_URL`, and forwards
 * JSON requests to the JARVIS v11 FastAPI backend with uniform error mapping.
 */
export async function proxyLifeOsToFastApi(
  options: FastApiProxyOptions,
): Promise<NextResponse> {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  if (!getFastApiBaseUrl()) {
    if (options.fallbackWhenUnconfigured !== undefined) {
      return jsonNoStore(options.fallbackWhenUnconfigured);
    }
    return jsonNoStore(
      {
        error:
          options.unconfiguredMessage ??
          "FastAPI backend (FASTAPI_INTERNAL_URL) is required.",
      },
      503,
    );
  }

  try {
    const init: RequestInit = { method: options.method ?? "GET" };
    if (options.forwardJsonBody && options.req) {
      init.headers = { "Content-Type": "application/json" };
      init.body = await options.req.text();
    }
    const data = await fetchFastApiJson<Record<string, unknown>>(
      options.path,
      init,
    );
    return jsonNoStore(data);
  } catch (err) {
    return handleLifeOsError(err, options.contextLabel);
  }
}
