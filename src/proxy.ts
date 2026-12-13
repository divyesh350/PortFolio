import { jwtVerify } from "jose";
import { NextResponse, type NextRequest } from "next/server";

const LEGACY_SESSION_COOKIE = "portfolio_admin_session";
export const TENANT_SESSION_COOKIE = "__Host-jv_t";
export const OWNER_SESSION_COOKIE = "__Host-jv_o";

type Plane = "public" | "app" | "hq" | "owner" | "local";

export function getConfiguredHosts() {
  const publicHost = (
    process.env.PUBLIC_HOST || "divyesh.mezudion.com"
  ).toLowerCase();
  return {
    publicHost,
    appHost: (process.env.APP_HOST || "jarvis.mezudion.com").toLowerCase(),
    hqHost: (process.env.HQ_HOST || publicHost).toLowerCase(),
  };
}

export function isOwnerPublicHostMerged(): boolean {
  const { publicHost, hqHost } = getConfiguredHosts();
  return publicHost === hqHost;
}

function buildAppHostRedirectUrl(
  request: NextRequest,
  pathname: string,
  search: string,
): URL {
  const { appHost } = getConfiguredHosts();
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(":", "") ||
    "https";
  return new URL(`${pathname}${search}`, `${proto}://${appHost}`);
}

function resolvePlane(request: NextRequest): Plane {
  const rawHost =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    request.nextUrl.hostname ||
    "";
  const host = (rawHost.split(":")[0] ?? "").trim().toLowerCase();
  const { publicHost, appHost, hqHost } = getConfiguredHosts();

  if (host === appHost) return "app";

  if (isOwnerPublicHostMerged() && host === publicHost) return "owner";

  if (host === hqHost) return "hq";
  if (host === publicHost) return "public";
  return "local";
}

function encodeSecret(raw: string | undefined): Uint8Array | null {
  if (!raw || raw.length < 32) {
    return null;
  }
  return new TextEncoder().encode(raw);
}

function getTenantSecret(): Uint8Array | null {
  return (
    encodeSecret(process.env.TENANT_JWT_KEY) ||
    encodeSecret(process.env.AUTH_SECRET)
  );
}

function getOwnerSecret(): Uint8Array | null {
  return (
    encodeSecret(process.env.OWNER_JWT_KEY) ||
    encodeSecret(process.env.AUTH_SECRET)
  );
}

interface ProxySessionState {
  authenticated: boolean;
  onboardingComplete?: boolean;
  role?: string;
}

async function verifyCookieToken(
  token: string | undefined,
  secret: Uint8Array | null,
  expectedAud?: "tenant" | "owner",
): Promise<ProxySessionState> {
  if (!token || !secret) {
    return { authenticated: false };
  }

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256", "EdDSA"],
      ...(expectedAud ? { audience: expectedAud } : {}),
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
    const role = typeof payload.role === "string" ? payload.role : undefined;
    return { authenticated: true, onboardingComplete, role };
  } catch {
    return { authenticated: false };
  }
}

const APP_ONLY_PREFIXES = [
  "/login",
  "/onboarding",
  "/today",
  "/chat",
  "/workspace",
  "/brain",
  "/automations",
  "/connections",
  "/keys",
  "/billing",
  "/profile",
  "/privacy",
  "/api/jarvis",
];

const HQ_ONLY_PREFIXES = [
  "/hq",
  "/overview",
  "/tenants",
  "/fleet",
  "/telegram",
  "/flags",
  "/audit",
  "/portfolio",
  "/plans",
  "/confirm",
  "/api/owner",
  "/obsidian",
];

function matchesAnyPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

type SessionAuthPlane = "hq" | "app" | "local";

function resolveSessionAuthPlane(
  plane: Plane,
  pathname: string,
): SessionAuthPlane {
  if (plane === "owner") {
    if (matchesAnyPrefix(pathname, HQ_ONLY_PREFIXES)) {
      return "hq";
    }
    return "app";
  }
  if (plane === "hq") return "hq";
  if (plane === "app") return "app";
  return "local";
}

async function getProxySessionState(
  request: NextRequest,
  plane: Plane,
  pathname: string,
): Promise<ProxySessionState> {
  const authPlane = resolveSessionAuthPlane(plane, pathname);

  if (authPlane === "hq") {
    const ownerToken = request.cookies.get(OWNER_SESSION_COOKIE)?.value;
    if (ownerToken) {
      return verifyCookieToken(ownerToken, getOwnerSecret(), "owner");
    }
    const legacy = request.cookies.get(LEGACY_SESSION_COOKIE)?.value;
    return verifyCookieToken(legacy, encodeSecret(process.env.AUTH_SECRET));
  }

  if (authPlane === "app") {
    const tenantToken = request.cookies.get(TENANT_SESSION_COOKIE)?.value;
    if (tenantToken) {
      return verifyCookieToken(tenantToken, getTenantSecret(), "tenant");
    }
    const legacy = request.cookies.get(LEGACY_SESSION_COOKIE)?.value;
    return verifyCookieToken(legacy, encodeSecret(process.env.AUTH_SECRET));
  }

  const tenantToken = request.cookies.get(TENANT_SESSION_COOKIE)?.value;
  if (tenantToken) {
    return verifyCookieToken(tenantToken, getTenantSecret(), "tenant");
  }
  const ownerToken = request.cookies.get(OWNER_SESSION_COOKIE)?.value;
  if (ownerToken) {
    return verifyCookieToken(ownerToken, getOwnerSecret(), "owner");
  }
  const legacyToken = request.cookies.get(LEGACY_SESSION_COOKIE)?.value;
  return verifyCookieToken(legacyToken, encodeSecret(process.env.AUTH_SECRET));
}

export async function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const plane = resolvePlane(request);

  if (plane === "public") {
    if (
      matchesAnyPrefix(pathname, APP_ONLY_PREFIXES) ||
      matchesAnyPrefix(pathname, HQ_ONLY_PREFIXES) ||
      pathname.startsWith("/admin") ||
      pathname.startsWith("/api/admin")
    ) {
      return new NextResponse(null, { status: 404 });
    }
    return NextResponse.next();
  }

  if (plane === "app") {
    if (matchesAnyPrefix(pathname, HQ_ONLY_PREFIXES)) {
      return new NextResponse(null, { status: 404 });
    }
  }

  if (plane === "hq") {
    if (pathname === "/") {
      return NextResponse.redirect(new URL("/hq", request.url), 307);
    }

    if (
      matchesAnyPrefix(pathname, APP_ONLY_PREFIXES) ||
      pathname.startsWith("/u/")
    ) {
      return new NextResponse(null, { status: 404 });
    }

    if (
      pathname === "/admin" ||
      (pathname.startsWith("/admin/") && !pathname.startsWith("/admin/login"))
    ) {
      return NextResponse.redirect(
        buildAppHostRedirectUrl(request, pathname, request.nextUrl.search),
        307,
      );
    }
  }

  if (
    pathname.startsWith("/api/auth/google/") ||
    pathname.startsWith("/api/auth/waitlist/")
  ) {
    return NextResponse.next();
  }

  const { authenticated, onboardingComplete } = await getProxySessionState(
    request,
    plane,
    pathname,
  );

  if (pathname.startsWith("/obsidian")) {
    if (!authenticated) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }

    return NextResponse.next();
  }

  if (pathname.startsWith("/admin/login") || pathname === "/login") {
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

  if (
    pathname.startsWith("/api/admin") ||
    pathname.startsWith("/api/jarvis") ||
    pathname.startsWith("/api/owner")
  ) {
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
    "/api/owner/:path*",
    "/obsidian",
    "/obsidian/:path*",
    "/hq/:path*",
    "/overview",
    "/tenants/:path*",
    "/fleet",
    "/telegram",
    "/flags",
    "/audit",
    "/portfolio",
    "/plans",
    "/confirm/:path*",
    "/login",
    "/onboarding",
    "/today",
    "/chat",
    "/workspace/:path*",
    "/brain/:path*",
    "/automations/:path*",
    "/connections/:path*",
    "/keys",
    "/preferences",
    "/billing",
    "/profile",
    "/privacy",
  ],
};
