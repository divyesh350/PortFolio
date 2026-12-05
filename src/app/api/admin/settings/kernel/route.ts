/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/settings/kernel`) managing encrypted
 *              Kernel API keys (`kernel_api_key`) with zero secret return and live verification.
 *
 * @responsibilities
 * - `GET`: Return masked key status (`lastFour`, `source`, `configured`).
 * - `POST`: Save or live-test Kernel API key without marking rejected keys as verified.
 * - `DELETE`: Clear stored Kernel API key.
 *
 * @dependencies
 * - next/server, zod
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/browser/kernel-secret-service
 *
 * @usedBy
 * - src/components/admin/settings/kernel-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearKernelApiKey,
  getKernelKeyStatus,
  saveKernelApiKey,
  testKernelApiKey,
} from "@/server/jarvis/browser/kernel-secret-service";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    apiKey: z.string().trim().min(8),
  }),
  z.object({
    action: z.literal("test"),
    apiKey: z.string().trim().min(8).optional(),
  }),
]);

export async function GET(): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const status = await getKernelKeyStatus();
  return NextResponse.json({ status }, { status: 200 });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid Kernel key payload." },
      { status: 400 },
    );
  }

  if (parsed.data.action === "test") {
    const res = await testKernelApiKey({ apiKeyOverride: parsed.data.apiKey });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }

  try {
    await saveKernelApiKey(parsed.data.apiKey);
    const status = await getKernelKeyStatus();
    return NextResponse.json({ ok: true, status }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save key." },
      { status: 400 },
    );
  }
}

export async function DELETE(): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  await clearKernelApiKey();
  const status = await getKernelKeyStatus();
  return NextResponse.json({ ok: true, status }, { status: 200 });
}
