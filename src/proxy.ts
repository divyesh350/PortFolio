/**
 * @file proxy.ts
 * @description Next.js 16 server request proxy enforcing host routing & Google SSO
 *              session gates across `divyesh.mezudion.com` and `jarvis.mezudion.com`.
 */

import { jwtVerify } from "jose";
import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "portfolio_admin_session";
const TENANT_SESSION_COOKIE = "__Host-jv_t";

const JARVIS_PROTECTED_PREFIXES = [
  "/today",
  "/brain",
  "/chat",
  "/skills",
  "/artifacts",
  "/life-os",
  "/obsidian",
  "/browser",
  "/career",
  "/recruiter",
  "/settings",
];

function getConfiguredHosts() {
  const publicHost = (
    process.env.PUBLIC_HOST || "divyesh.mezudion.com"
  ).toLowerCase();
  const jarvisHost = (
    process.env.JARVIS_HOST ||
    process.env.APP_HOST ||
    "jarvis.mezudion.com"
  ).toLowerCase();
  return { publicHost, jarvisHost };
}

function getRequestHostname(request: NextRequest): string {
  const rawHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host") ||
    request.nextUrl.hostname ||
    "";
  return (rawHost.split(":")[0] ?? "").trim().toLowerCase();
}

function isJarvisProtectedPath(pathname: string): boolean {
  return JARVIS_PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const rawSecret = process.env.AUTH_SECRET?.trim();
  if (!rawSecret || rawSecret.length < 32) {
    return false;
  }

  const token =
    request.cookies.get(SESSION_COOKIE)?.value ||
    request.cookies.get(TENANT_SESSION_COOKIE)?.value;
  if (!token) {
    return false;
  }

  try {
    const secret = new TextEncoder().encode(rawSecret);
    await jwtVerify(token, secret, { algorithms: ["HS256"] });
    return true;
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const host = getRequestHostname(request);
  const { jarvisHost } = getConfiguredHosts();
  const authenticated = await hasValidSession(request);

  if (host === jarvisHost) {
    if (pathname === "/") {
      return NextResponse.redirect(
        new URL(authenticated ? "/today" : "/login", request.url),
      );
    }
    if (pathname === "/login") {
      if (authenticated) {
        return NextResponse.redirect(new URL("/today", request.url));
      }
      return NextResponse.next();
    }
    if (pathname.startsWith("/admin")) {
      return NextResponse.redirect(
        new URL(authenticated ? "/today" : "/login", request.url),
      );
    }
    if (isJarvisProtectedPath(pathname) && !authenticated) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    return NextResponse.next();
  }

  // Portfolio / Owner host (divyesh.mezudion.com) and localhost dev
  if (pathname === "/admin/login") {
    if (authenticated) {
      return NextResponse.redirect(new URL("/admin", request.url));
    }
    return NextResponse.next();
  }

  if (pathname.startsWith("/admin") && !authenticated) {
    return NextResponse.redirect(new URL("/admin/login", request.url));
  }

  if (pathname === "/login") {
    if (authenticated) {
      return NextResponse.redirect(new URL("/today", request.url));
    }
    return NextResponse.next();
  }

  if (isJarvisProtectedPath(pathname) && !authenticated) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|models|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|glb|gltf|ico)$).*)",
  ],
};
