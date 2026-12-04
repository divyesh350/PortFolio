/**
 * @file route.ts
 * @description Admin-only JPEG proof for a browser session. The object key is a
 *              private B2 key, never a live browser URL.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { getB2ObjectBytes } from "@/server/jarvis/storage/b2-client";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const session = await getPrisma().browserSession.findUnique({
    where: { id },
  });
  const key = session?.proofKey || session?.lastScreenshotKey;
  if (!key) {
    return NextResponse.json(
      { error: "No screenshot stored." },
      { status: 404 },
    );
  }
  try {
    const bytes = await getB2ObjectBytes(key);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Screenshot could not be loaded." },
      { status: 404 },
    );
  }
}
