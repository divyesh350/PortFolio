import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const data = await fetchFastApiJson("/api/auth/google/login", {
      headers: { cookie: request.headers.get("cookie") || "" },
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json({ error: "OAuth failed" }, { status: 500 });
  }
}
