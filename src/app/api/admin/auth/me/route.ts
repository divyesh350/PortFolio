import { NextResponse } from "next/server";

import { getSessionFromCookies } from "@/server/auth/session";

export async function GET() {
  const session = await getSessionFromCookies();

  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({ user: session });
}
