/**
 * @file route.ts
 * @description Admin Backblaze B2 storage credentials & connectivity check endpoint
 *              (`/api/admin/settings/b2`). Supports GET status, POST save/test (`HeadBucketCommand`),
 *              and DELETE database secrets cleanly.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Never return `b2_key_id` or `b2_app_key` plaintext in responses.
 * - Validate endpoint HTTPS format and verify live bucket access via `testB2Connection()`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Strict validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/storage/b2-secret-service.ts
 * - src/server/jarvis/storage/b2-client.ts
 *
 * @usedBy
 * - src/components/admin/settings/b2-storage-card.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { testB2Connection } from "@/server/jarvis/storage/b2-client";
import {
  B2_SECRET_KINDS,
  clearB2Credentials,
  getB2SettingsStatus,
  resolveB2Config,
  saveB2Credentials,
  type B2SecretKind,
} from "@/server/jarvis/storage/b2-secret-service";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    b2_endpoint: z.string().trim().optional(),
    b2_region: z.string().trim().optional(),
    b2_bucket: z.string().trim().optional(),
    b2_key_id: z.string().trim().optional(),
    b2_app_key: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("test"),
    b2_endpoint: z.string().trim().optional(),
    b2_region: z.string().trim().optional(),
    b2_bucket: z.string().trim().optional(),
    b2_key_id: z.string().trim().optional(),
    b2_app_key: z.string().trim().optional(),
  }),
]);

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const status = await getB2SettingsStatus();
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[GET /api/admin/settings/b2] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load Backblaze B2 status." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid B2 request." },
      { status: 400 },
    );
  }

  try {
    const data = parsed.data;
    if (data.action === "save") {
      const status = await saveB2Credentials({
        b2_endpoint: data.b2_endpoint,
        b2_region: data.b2_region,
        b2_bucket: data.b2_bucket,
        b2_key_id: data.b2_key_id,
        b2_app_key: data.b2_app_key,
      });
      return NextResponse.json({ success: true, status });
    }

    // action === "test": allow testing stored config merged with any unsaved form overrides
    const stored = await resolveB2Config().catch(() => null);
    const mergedEndpoint =
      data.b2_endpoint?.replace(/\/+$/, "") || stored?.endpoint || "";
    const mergedRegion = data.b2_region || stored?.region || "";
    const mergedBucket = data.b2_bucket || stored?.bucket || "";
    const mergedKeyId = data.b2_key_id || stored?.keyId || "";
    const mergedAppKey = data.b2_app_key || stored?.appKey || "";

    const overrideConfig =
      mergedEndpoint &&
      mergedRegion &&
      mergedBucket &&
      mergedKeyId &&
      mergedAppKey
        ? {
            endpoint: mergedEndpoint,
            region: mergedRegion,
            bucket: mergedBucket,
            keyId: mergedKeyId,
            appKey: mergedAppKey,
          }
        : null;

    const testResult = await testB2Connection({
      configOverride: overrideConfig,
    });
    return NextResponse.json(testResult, {
      status: testResult.ok ? 200 : 400,
    });
  } catch (err) {
    console.error("[POST /api/admin/settings/b2] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Backblaze B2 settings operation failed.",
      },
      { status: 400 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    kind?: string;
  } | null;

  const kind =
    body?.kind && (B2_SECRET_KINDS as readonly string[]).includes(body.kind)
      ? (body.kind as B2SecretKind)
      : undefined;

  try {
    const status = await clearB2Credentials(kind);
    return NextResponse.json({ success: true, status });
  } catch (err) {
    console.error("[DELETE /api/admin/settings/b2] Failed:", err);
    return NextResponse.json(
      { error: "Failed to clear Backblaze B2 secrets." },
      { status: 500 },
    );
  }
}
