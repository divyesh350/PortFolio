import { jwtVerify } from "jose";
import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "portfolio_admin_session";

function getAuthSecret(): Uint8Array | null {
  const secret = process.env.AUTH_SECRET;

  if (!secret || secret.length < 32) {
    return null;
  }

  return new TextEncoder().encode(secret);
}

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (!token) {
    return false;
  }

  const secret = getAuthSecret();

  if (!secret) {
    return false;
  }

  try {
    await jwtVerify(token, secret, { algorithms: ["HS256"] });
    return true;
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const authenticated = await hasValidSession(request);

  if (pathname.startsWith("/obsidian")) {
    if (!authenticated) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/admin/login")) {
    if (authenticated) {
      return NextResponse.redirect(new URL("/admin", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/admin")) {
    if (!authenticated) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/api/admin") || pathname.startsWith("/api/jarvis")) {
    const isPublicAuthRoute =
      pathname === "/api/admin/auth/login" ||
      pathname.startsWith("/api/admin/auth/login");
    const isRunnerBearerRoute =
      (pathname.startsWith("/api/jarvis/jobs/runner/") ||
        pathname.startsWith("/api/jarvis/browser/worker/")) &&
      Boolean(request.headers.get("authorization")?.startsWith("Bearer "));

    if (!isPublicAuthRoute && !isRunnerBearerRoute && !authenticated) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/admin/:path*",
    "/api/admin/:path*",
    "/api/jarvis/:path*",
    "/obsidian",
    "/obsidian/:path*",
  ],
};
