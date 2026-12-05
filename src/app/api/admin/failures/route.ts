/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/failures`) for listing captured `TurnFailure`
 *              entries (web, Telegram, and voice transcripts) and updating triage status.
 *
 * @responsibilities
 * - Enforce admin JWT authentication via `requireAdminSession()`.
 * - `GET`: Filter failures by `status`, `channel`, and `errorKind`.
 * - `PATCH`: Update failure status (`open` | `triaged` | `promoted` | `dismissed`) and note.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: schema validation
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/training/failures-service: listTurnFailures, updateTurnFailureStatus, TURN_FAILURE_STATUSES
 *
 * @usedBy
 * - src/components/admin/brain/failures-inbox.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  listTurnFailures,
  TURN_FAILURE_STATUSES,
  updateTurnFailureStatus,
} from "@/server/jarvis/training/failures-service";

const patchSchema = z.object({
  id: z.string().trim().min(1),
  status: z.enum(TURN_FAILURE_STATUSES),
  correction: z.string().trim().max(1000).nullable().optional(),
});

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const status = request.nextUrl.searchParams.get("status") ?? undefined;
    const channel = request.nextUrl.searchParams.get("channel") ?? undefined;
    const errorKind =
      request.nextUrl.searchParams.get("errorKind") ?? undefined;
    const failures = await listTurnFailures({ status, channel, errorKind });
    return NextResponse.json(
      { failures },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to load turn failures.",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid payload." },
      { status: 400 },
    );
  }

  try {
    const updated = await updateTurnFailureStatus(
      parsed.data.id,
      parsed.data.status,
      parsed.data.correction,
    );
    return NextResponse.json({ ok: true, failure: updated }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to update turn failure.",
      },
      { status: 500 },
    );
  }
}
