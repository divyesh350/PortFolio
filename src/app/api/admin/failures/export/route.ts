/**
 * @file route.ts
 * @description Admin export endpoint (`/api/admin/failures/export`) producing a
 *              redacted Markdown or JSONL review bundle from `TurnFailure` rows.
 *
 * @responsibilities
 * - Enforce admin JWT session via `requireAdminSession()`.
 * - Load filtered `TurnFailure` entries and run `buildRedactedFailuresReviewBundle()`.
 * - Support `?format=markdown|jsonl` download responses.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/training/failures-service: listTurnFailures, buildRedactedFailuresReviewBundle
 *
 * @usedBy
 * - src/components/admin/brain/failures-inbox.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  buildRedactedFailuresReviewBundle,
  listTurnFailures,
} from "@/server/jarvis/training/failures-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const status = request.nextUrl.searchParams.get("status") ?? undefined;
    const channel = request.nextUrl.searchParams.get("channel") ?? undefined;
    const format = request.nextUrl.searchParams.get("format") ?? "markdown";

    const failures = await listTurnFailures({ status, channel, limit: 200 });
    const bundle = buildRedactedFailuresReviewBundle(failures);

    if (format === "jsonl") {
      return new NextResponse(bundle.jsonl, {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Content-Disposition":
            'attachment; filename="jarvis-failures-redacted.jsonl"',
        },
      });
    }

    return new NextResponse(bundle.markdown, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="jarvis-failures-review.md"',
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to export redacted failure bundle.",
      },
      { status: 500 },
    );
  }
}
