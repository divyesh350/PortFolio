/**
 * @file route.ts
 * @description Admin list of browser sessions. Live URLs are read from Redis
 *              for the signed-in admin and are not written to the response log.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { listBrowserSessions } from "@/server/jarvis/browser/session-service";

export async function GET(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const activeOnly = req.nextUrl.searchParams.get("active") === "1";
  const sessions = await listBrowserSessions(activeOnly);
  return NextResponse.json({ sessions });
}
