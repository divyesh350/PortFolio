/**
 * @file route.ts
 * @description Canonical admin endpoint returning the live JARVIS operational state
 *              summary (Goals, Tasks, Habits, Money, Schedules, Service Health, Setup)
 *              for the `Today` view and `Chat` Context panel.
 *
 * @responsibilities
 * - Enforce admin JWT session via `requireAdminSession`.
 * - Delegate aggregation strictly to `getStateSummary` so UI and Chat match 1:1.
 * - Return `no-store` cache headers for live operational counts.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/state-query-service: getStateSummary
 *
 * @usedBy
 * - src/components/admin/today/*
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getStateSummary } from "@/server/jarvis/state-query-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const includeHealthParam =
      request.nextUrl.searchParams.get("includeHealth");
    const includeSetupParam = request.nextUrl.searchParams.get("includeSetup");
    const includeServiceHealth = includeHealthParam !== "false";
    const includeSetup = includeSetupParam !== "false";

    const summary = await getStateSummary({
      includeServiceHealth,
      includeSetup,
    });
    return NextResponse.json(summary, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[GET /api/admin/state/summary] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load operational state summary." },
      { status: 500 },
    );
  }
}
