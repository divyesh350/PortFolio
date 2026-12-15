import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const error = searchParams.get("error");

    const data = await fetchFastApiJson(
      `/api/auth/google/callback?${new URLSearchParams({ code: code || "", state: state || "", error: error || "" })}`,
      { headers: { cookie: request.headers.get("cookie") || "" } },
    );
    return NextResponse.json(data);
  } catch {
    return NextResponse.redirect(
      new URL("/jarvis/login?error=oauth_failed", request.url),
    );
  }
}
