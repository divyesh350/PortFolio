/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/settings/anchor`) managing encrypted
 *              Anchor Browser API keys (`anchor_api_key`) with zero secret leakage.
 *
 * @responsibilities
 * - `GET`: Return masked key status (`lastFour`, `source`, `configured`).
 * - `POST`: Save or live-test Anchor API key.
 * - `DELETE`: Clear stored Anchor API key.
 *
 * @dependencies
 * - next/server, zod
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/browser/anchor-secret-service
 *
 * @usedBy
 * - src/components/admin/settings/anchor-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearAnchorApiKey,
  getAnchorKeyStatus,
  saveAnchorApiKey,
  testAnchorApiKey,
} from "@/server/jarvis/browser/anchor-secret-service";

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
  const status = await getAnchorKeyStatus();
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
      { error: "Invalid Anchor key payload." },
      { status: 400 },
    );
  }

  if (parsed.data.action === "test") {
    const res = await testAnchorApiKey({ apiKeyOverride: parsed.data.apiKey });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }

  try {
    await saveAnchorApiKey(parsed.data.apiKey);
    const status = await getAnchorKeyStatus();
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
  await clearAnchorApiKey();
  const status = await getAnchorKeyStatus();
  return NextResponse.json({ ok: true, status }, { status: 200 });
}
