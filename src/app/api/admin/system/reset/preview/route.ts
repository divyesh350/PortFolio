/**
 * @file route.ts
 * @description Authenticated GET alias for Selective Factory Reset live row-count preview
 *              (`/api/admin/system/reset/preview`).
 *
 * @responsibilities
 * - Enforce admin session via `requireAdminSession()`.
 * - Return live category row counts and protected-resources summary via `getSystemResetPreview()`.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/system-reset-service: getSystemResetPreview
 *
 * @usedBy
 * - Admin Selective Reset & tests
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getSystemResetPreview } from "@/server/jarvis/system-reset-service";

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
    console.error("[GET /api/admin/system/reset/preview] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load reset preview." },
      { status: 500 },
    );
  }
}
