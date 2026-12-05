/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/browser/logins`) returning redacted
 *              `SiteConnection` statuses for all supported portals.
 *
 * @dependencies
 * - next/server, src/server/auth/session, src/server/jarvis/browser/site-login-service
 *
 * @usedBy
 * - src/components/admin/settings/browser-logins-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { listSiteConnections } from "@/server/jarvis/browser/site-login-service";

export async function GET(): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const connections = await listSiteConnections();
    return NextResponse.json(
      { connections },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to load site connections.",
      },
      { status: 500 },
    );
  }
}
