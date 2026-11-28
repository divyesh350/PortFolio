/**
 * @file route.ts
 * @description Admin selective JARVIS reset API (`/api/admin/system/reset`).
 */

import { type NextRequest, NextResponse } from "next/server";

import { requireAdminSession } from "@/server/auth/session";
import {
  executeSelectiveSystemReset,
  getSystemResetPreview,
  resetSelectionSchema,
} from "@/server/jarvis/system-reset-service";

export const maxDuration = 60;

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const preview = await getSystemResetPreview();
    return NextResponse.json(preview);
  } catch (err) {
    console.error("[GET /api/admin/system/reset] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load reset preview." },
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
  const parsed = resetSelectionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid reset payload.",
      },
      { status: 400 },
    );
  }

  try {
    const receipt = await executeSelectiveSystemReset(parsed.data);
    return NextResponse.json(receipt);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Reset failed unexpectedly.";
    console.error("[POST /api/admin/system/reset] Failed:", err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
