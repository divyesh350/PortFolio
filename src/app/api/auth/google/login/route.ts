import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { prefersLocalPasswordLogin } from "@/lib/local-dev-host";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (prefersLocalPasswordLogin(host)) {
    const next = request.nextUrl.searchParams.get("next") ?? "";
    const loginPath = next.startsWith("/admin") ? "/admin/login" : "/login";
    const url = new URL(loginPath, request.url);
    url.searchParams.set("error", "password_required");
    return NextResponse.redirect(url);
  }

  return proxyRequestToFastApi(
    request,
    `/api/auth/google/login${request.nextUrl.search}`,
  );
}
