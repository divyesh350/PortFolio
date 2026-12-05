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
 * - next/server: NextResponse
 * - zod: z
 * - @/server/http/api-route: guardAdminSessionResponse, parseJsonBody
 * - @/server/admin/settings-upstash-mutation: clearUpstashSetting, saveUpstashSetting
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import {
  clearUpstashSetting,
  saveUpstashSetting,
} from "@/server/admin/settings-upstash-mutation";
import {
  guardAdminSessionResponse,
  parseJsonBody,
} from "@/server/http/api-route";

const saveUpstashSchema = z.object({
  kind: z.string().trim().min(1, "kind is required.").max(64),
  value: z.string().max(4096),
});

const deleteUpstashSchema = z.object({
  kind: z.string().trim().min(1, "kind is required.").max(64),
});

export async function POST(request: Request) {
  const unauthorized = await guardAdminSessionResponse();
  if (unauthorized) return unauthorized;

  const parsed = await parseJsonBody(request, saveUpstashSchema, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await saveUpstashSetting(
      parsed.data.kind,
      parsed.data.value,
    );
    const status = result.success ? 200 : 400;
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[AdminUpstashSettings] Save failed:", err);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to save encrypted Upstash credential.",
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  const unauthorized = await guardAdminSessionResponse();
  if (unauthorized) return unauthorized;

  const parsed = await parseJsonBody(request, deleteUpstashSchema, 8 * 1024);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await clearUpstashSetting(parsed.data.kind);
    const status = result.success ? 200 : 400;
    return NextResponse.json(result, { status });
  } catch (err: unknown) {
    console.error("[AdminUpstashSettings] Clear failed:", err);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to clear Upstash credential.",
      },
      { status: 500 },
    );
  }
}
