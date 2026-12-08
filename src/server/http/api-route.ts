/**
 * @file api-route.ts
 * @description Shared API route security helpers: body byte-cap + Zod validation,
 *              trusted client IP extraction, admin session enforcement, and sanitized
 *              error responses for Next.js Route Handlers.
 *
 * @responsibilities
 * - Enforce `maxBytes` caps and Zod validation on JSON request bodies.
 * - Extract trusted client IP headers cleanly without header-injection risk.
 * - Return `no-store` sanitized JSON error payloads without internal stack leaks.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: z
 * - @/server/auth/session: requireAdminSession
 *
 * @usedBy
 * - src/app/api/**
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";

export const DEFAULT_JSON_MAX_BYTES = 256 * 1024;

/**
 * Resolves the external public origin for OAuth redirect URIs and redirects,
 * honoring reverse-proxy headers (`x-forwarded-host`, `x-forwarded-proto`) and
 * `NEXT_PUBLIC_APP_URL` when running behind Caddy/Docker or Vercel.
 */
export function resolveRequestOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(
    /\/+$/,
    "",
  );
  const fwdHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (fwdHost) {
    let fwdProto =
      req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
      req.nextUrl.protocol.replace(":", "") ||
      "https";
    const hostOnly = fwdHost.split(":")[0]?.toLowerCase() ?? "";
    const isLocalHost =
      hostOnly === "localhost" ||
      hostOnly === "127.0.0.1" ||
      hostOnly === "0.0.0.0";
    if (
      fwdProto === "http" &&
      !isLocalHost &&
      process.env.NODE_ENV === "production"
    ) {
      fwdProto = "https";
    }
    return `${fwdProto}://${fwdHost}`.replace(/\/+$/, "");
  }

  const hostname = req.nextUrl.hostname;
  if (configured && (hostname === "0.0.0.0" || hostname === "web")) {
    return configured;
  }

  const origin = req.nextUrl.origin.replace(/\/+$/, "");
  const isLocalOrigin =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0";
  if (
    origin.startsWith("http://") &&
    !isLocalOrigin &&
    process.env.NODE_ENV === "production"
  ) {
    return origin.replace(/^http:\/\//, "https://");
  }

  return origin;
}

export function jsonNoStoreError(error: string, status: number): NextResponse {
  return NextResponse.json(
    { error },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

/**
 * Extracts client IP preferring Vercel platform headers before `x-forwarded-for`.
 */
export function getTrustedClientIp(req: Request | NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",")[0];
  if (vercelIp?.trim()) return vercelIp.trim();

  const xff = req.headers.get("x-forwarded-for")?.split(",")[0];
  if (xff?.trim()) return xff.trim();

  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface ParseJsonOptions {
  maxBytes?: number;
  allowEmpty?: boolean;
}

/**
 * Reads and validates a JSON request body with strict byte-size and Zod bounds.
 */
export async function parseJsonBody<S extends z.ZodTypeAny>(
  req: Request,
  schema: S,
  options: number | ParseJsonOptions = DEFAULT_JSON_MAX_BYTES,
): Promise<
  { ok: true; data: z.infer<S> } | { ok: false; response: NextResponse }
> {
  const maxBytes =
    typeof options === "number"
      ? options
      : (options.maxBytes ?? DEFAULT_JSON_MAX_BYTES);
  const allowEmpty =
    typeof options === "number" ? false : Boolean(options.allowEmpty);

  const rawLengthHeader = req.headers.get("content-length");
  if (rawLengthHeader) {
    const declared = Number(rawLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        response: jsonNoStoreError(
          "Request payload exceeds maximum allowed size.",
          413,
        ),
      };
    }
  }

  let rawText = "";
  try {
    rawText = await req.text();
  } catch {
    return {
      ok: false,
      response: jsonNoStoreError("Unable to read request body.", 400),
    };
  }

  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    return {
      ok: false,
      response: jsonNoStoreError(
        "Request payload exceeds maximum allowed size.",
        413,
      ),
    };
  }

  if (!rawText.trim()) {
    if (!allowEmpty) {
      return {
        ok: false,
        response: jsonNoStoreError("Request JSON body is required.", 400),
      };
    }
    const emptyParsed = schema.safeParse({});
    if (!emptyParsed.success) {
      return {
        ok: false,
        response: jsonNoStoreError(
          emptyParsed.error.issues[0]?.message ?? "Invalid request payload.",
          400,
        ),
      };
    }
    return { ok: true, data: emptyParsed.data };
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: jsonNoStoreError("Malformed JSON payload.", 400),
    };
  }

  const parsed = schema.safeParse(rawJson);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonNoStoreError(
        parsed.error.issues[0]?.message ?? "Invalid request payload.",
        400,
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Defense-in-depth admin route guard helper returning either null or a 401 response.
 */
export async function guardAdminSessionResponse(): Promise<NextResponse | null> {
  try {
    await requireAdminSession();
    return null;
  } catch {
    return jsonNoStoreError("Unauthorized", 401);
  }
}
