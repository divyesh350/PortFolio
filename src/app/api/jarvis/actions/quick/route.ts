/**
 * @file route.ts
 * @description Authenticated admin API route for one-click Web CommandChat ActionChips
 *              (`POST /api/jarvis/actions/quick`).
 *
 * @responsibilities
 * - Enforce admin session authentication via `requireAdminSession()`.
 * - Delegate payload validation, Redis idempotency, DB mutation, and cache invalidation
 *   to `executeQuickAction`.
 * - Return `{ ok, statusLabel, mutatedDomains, nextChip }` with clean HTTP status codes.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/life-os/quick-action-service: executeQuickAction
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { executeQuickAction } from "@/server/jarvis/life-os/quick-action-service";

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  try {
    const result = await executeQuickAction(body);
    if (!result.ok) {
      return NextResponse.json(result, {
        status: result.error === "Task not found." ? 404 : 400,
      });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/jarvis/actions/quick] Failed:", err);
    return NextResponse.json(
      {
        ok: false,
        statusLabel: "Failed to run quick action.",
        mutatedDomains: [],
        error: err instanceof Error ? err.message : "Quick action failed.",
      },
      { status: 500 },
    );
  }
}
