/**
 * @file route.ts
 * @description Admin-only endpoint to retrieve a persisted JarvisMessage by ID
 *              so the live voice drawer loads the full reply text without overflowing response headers.
 *
 * @responsibilities
 * - Verify admin JWT session via requireAdminSession().
 * - Look up a JarvisMessage record by ID via getChatMessageById().
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/chat-service.ts: getChatMessageById
 *
 * @usedBy
 * - src/hooks/use-live-voice-call.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getChatMessageById } from "@/server/jarvis/chat-service";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await context.params;
    const message = await getChatMessageById(id);
    if (!message) {
      return NextResponse.json(
        { error: "Message not found." },
        { status: 404 },
      );
    }

    return NextResponse.json(
      { message },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to load message.",
      },
      { status: 500 },
    );
  }
}
