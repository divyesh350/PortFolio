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

interface ProxySessionState {
  authenticated: boolean;
  onboardingComplete?: boolean;
}

async function getProxySessionState(
  request: NextRequest,
): Promise<ProxySessionState> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (!token) {
    return { authenticated: false };
  }

  const secret = getAuthSecret();

  if (!secret) {
    return { authenticated: false };
  }

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
    });
    if (
      payload.role === "waitlist" ||
      payload.status === "waitlist" ||
      payload.status === "suspended"
    ) {
      return { authenticated: false };
    }
    const onboardingComplete =
      typeof payload.onboardingComplete === "boolean"
        ? payload.onboardingComplete
        : undefined;
    return { authenticated: true, onboardingComplete };
  } catch {
    return { authenticated: false };
  }
}

export async function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  if (
    pathname.startsWith("/api/auth/google/") ||
    pathname.startsWith("/api/auth/waitlist/")
  ) {
    return NextResponse.next();
  }

  const { authenticated, onboardingComplete } =
    await getProxySessionState(request);

  if (pathname.startsWith("/obsidian")) {
    if (!authenticated) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/admin/login")) {
    if (authenticated) {
      if (onboardingComplete === false) {
        return NextResponse.redirect(new URL("/admin/onboarding", request.url));
      }
      return NextResponse.redirect(new URL("/admin", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/admin")) {
    if (!authenticated) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }

    if (
      onboardingComplete === false &&
      !pathname.startsWith("/admin/onboarding")
    ) {
      return NextResponse.redirect(new URL("/admin/onboarding", request.url));
    }

    if (
      onboardingComplete === true &&
      pathname === "/admin/onboarding" &&
      searchParams.get("rerun") !== "1"
    ) {
      return NextResponse.redirect(new URL("/admin/chat", request.url));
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
