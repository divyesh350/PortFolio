/**
 * @file route.ts
 * @description Authenticated REST mutations for Upstash Redis and QStash credentials.
 *              Used instead of Server Actions on /admin/settings to avoid action-ID
 *              mismatches after Vercel deploys.
 *
 * @responsibilities
 * - POST: validate and save an encrypted Upstash secret.
 * - DELETE: clear a database Upstash secret (env fallback restored).
 *
 * @dependencies
 * - src/server/auth/session.ts
 * - src/server/admin/settings-upstash-mutation.ts
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearUpstashSetting,
  saveUpstashSetting,
} from "@/server/admin/settings-upstash-mutation";

async function guardSession() {
  try {
    await requireAdminSession();
    return true;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  if (!(await guardSession())) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    kind?: string;
    value?: string;
  } | null;

  if (!body?.kind || typeof body.value !== "string") {
    return NextResponse.json(
      { success: false, error: "Request body must include kind and value." },
      { status: 400 },
    );
  }

  try {
    const result = await saveUpstashSetting(body.kind, body.value);
    const status = result.success ? 200 : 400;
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[AdminUpstashSettings] Save failed:", err);
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Failed to save encrypted Upstash credential.",
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  if (!(await guardSession())) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    kind?: string;
  } | null;

  if (!body?.kind) {
    return NextResponse.json(
      { success: false, error: "Request body must include kind." },
      { status: 400 },
    );
  }

  try {
    const result = await clearUpstashSetting(body.kind);
    const status = result.success ? 200 : 400;
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[AdminUpstashSettings] Clear failed:", err);
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Failed to clear Upstash credential.",
      },
      { status: 500 },
    );
  }
}
