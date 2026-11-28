/**
 * @file route.ts
 * @description Admin Inngest single-deploy credentials & health check endpoint
 *              (`/api/admin/settings/inngest`). Supports GET masked status,
 *              POST save / live Event Key ping test, and DELETE database secrets cleanly.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Never expose `inngest_event_key`, `inngest_signing_key`, or fallback signing key plaintext.
 * - Validate and encrypt credentials via `inngest-secret-service.ts`.
 * - Test live Event Key reachability via `testInngestConnection()`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Payload validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/jobs/inngest-secret-service.ts
 *
 * @usedBy
 * - src/components/admin/settings/inngest-keys-card.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearInngestCredentials,
  getInngestSettingsStatus,
  INNGEST_SECRET_KINDS,
  saveInngestCredentials,
  testInngestConnection,
  type InngestSecretKind,
} from "@/server/jarvis/jobs/inngest-secret-service";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    inngest_event_key: z.string().trim().optional(),
    inngest_signing_key: z.string().trim().optional(),
    inngest_signing_key_fallback: z.string().trim().optional(),
    inngest_dev: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("test"),
    inngest_event_key: z.string().trim().optional(),
    inngest_signing_key: z.string().trim().optional(),
    inngest_dev: z.string().trim().optional(),
  }),
]);

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const status = await getInngestSettingsStatus();
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[GET /api/admin/settings/inngest] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load Inngest configuration status." },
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
      { error: parsed.error.issues[0]?.message ?? "Invalid Inngest payload." },
      { status: 400 },
    );
  }

  try {
    const data = parsed.data;
    if (data.action === "save") {
      const status = await saveInngestCredentials({
        inngest_event_key: data.inngest_event_key,
        inngest_signing_key: data.inngest_signing_key,
        inngest_signing_key_fallback: data.inngest_signing_key_fallback,
        inngest_dev: data.inngest_dev,
      });
      return NextResponse.json({ success: true, status });
    }

    const result = await testInngestConnection({
      configOverride: {
        eventKey: data.inngest_event_key || undefined,
        signingKey: data.inngest_signing_key || undefined,
        inngestDev: data.inngest_dev || undefined,
      },
    });
    return NextResponse.json(result, {
      status: result.ok ? 200 : 400,
    });
  } catch (err) {
    console.error("[POST /api/admin/settings/inngest] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Inngest settings operation failed.",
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
    body?.kind &&
    (INNGEST_SECRET_KINDS as readonly string[]).includes(body.kind)
      ? (body.kind as InngestSecretKind)
      : undefined;

  try {
    const status = await clearInngestCredentials(kind);
    return NextResponse.json({ success: true, status });
  } catch (err) {
    console.error("[DELETE /api/admin/settings/inngest] Failed:", err);
    return NextResponse.json(
      { error: "Failed to clear Inngest secrets." },
      { status: 500 },
    );
  }
}
