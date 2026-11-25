/**
 * @file route.ts
 * @description Authenticated lightweight endpoint returning only the configured AI provider
 *              key count (0..4) for the admin rail arc ring after initial paint.
 *
 * @responsibilities
 * - Verify admin JWT session via requireAdminSession().
 * - Return `{ configuredKeysCount }` with zero key values, lastFour, or secrets.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/provider-secret-service.ts: getProviderKeyStatus
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const keyStatuses = await getProviderKeyStatus();
    const configuredKeysCount = keyStatuses.filter(
      (k) => k.source !== "missing",
    ).length;

    return NextResponse.json(
      { configuredKeysCount },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.warn("[AdminKeysCount] Failed reading provider key status:", err);
    return NextResponse.json(
      { configuredKeysCount: 0 },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
