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
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/life-os/life-os-service.ts: LifeOsError
 *
 * @usedBy
 * - src/app/api/admin/life-os/*
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { NextResponse } from "next/server";
import { ZodError } from "zod";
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
