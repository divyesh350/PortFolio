/**
 * @file route.ts
 * @description Canonical admin endpoint powering `/admin/usage` ("Usage & Errors").
 *              Returns AI token metrics, live TPM/RPM/RPD/TPD model rotation headroom,
 *              active 429 cooldowns & schema breakers, drillable AI errors, and all 3rd-party APIs.
 *
 * @responsibilities
 * - Enforce admin JWT session via `requireAdminSession`.
 * - Validate optional `?range=today|7d|all` parameter.
 * - Return `UsageObservabilityHubPayload` with `no-store` cache headers.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/usage-repository: getUsageObservabilityHubData
 *
 * @usedBy
 * - src/components/admin/usage/UsageObservabilityDashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getUsageObservabilityHubData } from "@/server/jarvis/usage-repository";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const range = request.nextUrl.searchParams.get("range") ?? "7d";
    const data = await getUsageObservabilityHubData({ range });
    return NextResponse.json(data, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[GET /api/admin/usage/overview] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to load usage overview.",
      },
      { status: 500 },
    );
  }
}
