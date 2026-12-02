/**
 * @file route.ts
 * @description Admin API endpoint returning drillable API/LLM error counts grouped
 *              by `provider` and `errorKind` (`rate_limit`, `server_5xx`, `timeout`,
 *              `auth`, `schema_invalid`, `tool_error`).
 *
 * @responsibilities
 * - Enforce admin session auth.
 * - Validate optional `range` (`today` | `7d` | `all`) and `provider` query filters.
 * - Return `UsageErrorsBreakdownResult` from `getApiUsageErrorsBreakdown`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/usage-repository: getApiUsageErrorsBreakdown
 *
 * @usedBy
 * - /admin/usage error drilldown UI
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getApiUsageErrorsBreakdown } from "@/server/jarvis/usage-repository";

export async function GET(request: NextRequest) {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const range = request.nextUrl.searchParams.get("range") ?? "7d";
    const provider = request.nextUrl.searchParams.get("provider") ?? undefined;
    const data = await getApiUsageErrorsBreakdown({ range, provider });
    return NextResponse.json(data);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to load usage error breakdown.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
