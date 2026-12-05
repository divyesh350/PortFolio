/**
 * @file route.ts
 * @description Canonical admin endpoint returning the versioned, Redis-cached JARVIS
 *              `StateSnapshot` (`jarvis:state:v1` + `jarvis:state:version:1`) backing UI
 *              and Chat/Voice/Telegram parity.
 *
 * @responsibilities
 * - Enforce admin JWT session via `requireAdminSession`.
 * - Support `?refresh=1` to bypass cache when triggered manually.
 * - Return `no-store` cache headers.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/state-snapshot-service: getAuthoritativeStateSnapshot
 *
 * @usedBy
 * - Admin diagnostics & Playwright parity tests
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getAuthoritativeStateSnapshot } from "@/server/jarvis/state-snapshot-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
    const includeServiceHealth =
      request.nextUrl.searchParams.get("includeHealth") !== "false";

    const snapshot = await getAuthoritativeStateSnapshot({
      forceRefresh,
      includeServiceHealth,
    });

    return NextResponse.json(snapshot, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[GET /api/admin/state/snapshot] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load authoritative state snapshot." },
      { status: 500 },
    );
  }
}
