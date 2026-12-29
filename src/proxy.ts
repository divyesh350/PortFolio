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
  "/mail",
  "/brain",
  "/chat",
  "/tasks",
  "/agents",
  "/skills",
  "/artifacts",
  "/life-os",
  "/obsidian",
  "/browser",
  "/career",
  "/recruiter",
  "/settings",
];

const INTERNAL_PROXY_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "web"]);
const HOSTNAME_LABEL_RE = /^[a-z0-9.-]+$/;

function getConfiguredHosts() {
  const publicHost = normalizeHostname(
    process.env.PUBLIC_HOST || "divyesh.mezudion.com",
  );
  const jarvisHost = normalizeHostname(
    process.env.JARVIS_HOST || process.env.APP_HOST || "jarvis.mezudion.com",
  );
  return { publicHost, jarvisHost };
}

function normalizeHostname(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  // Reject multi-value, whitespace, path, or credential-bearing host headers.
  if (
    !trimmed ||
    trimmed.includes(",") ||
    trimmed.includes("@") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /\s/.test(trimmed)
  ) {
    return "";
  }
  const withoutBrackets = trimmed.startsWith("[")
    ? trimmed.slice(
        1,
        trimmed.indexOf("]") > 0 ? trimmed.indexOf("]") : undefined,
      )
    : (trimmed.split(":")[0] ?? "");
  const normalized = withoutBrackets.replace(/\.+$/, "").toLowerCase();
  if (!normalized) return "";
  if (normalized === "::1") return normalized;
  return HOSTNAME_LABEL_RE.test(normalized) ? normalized : "";
}

function isInternalProxyHost(host: string): boolean {
  return INTERNAL_PROXY_HOSTS.has(host) || host.endsWith(".internal");
}

function getRequestHostname(
  request: NextRequest,
  configured: { publicHost: string; jarvisHost: string },
): string {
  const directHost =
    normalizeHostname(request.headers.get("host")) ||
    normalizeHostname(request.nextUrl.hostname);
  const forwardedHost = normalizeHostname(
    request.headers.get("x-forwarded-host"),
  );
  const isKnownHost =
    forwardedHost === configured.publicHost ||
    forwardedHost === configured.jarvisHost;

  // Only honor a single clean X-Forwarded-Host when explicitly behind a trusted
  // proxy or when direct Host is absent/internal and matches a configured host.
  if (
    forwardedHost &&
    ((process.env.TRUST_PROXY_HEADERS === "true" &&
      (isKnownHost || !directHost)) ||
      !directHost ||
      (isInternalProxyHost(directHost) && isKnownHost))
  ) {
    return forwardedHost;
  }

  return directHost;
}

function isJarvisProtectedPath(pathname: string): boolean {
  return JARVIS_PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function hasRequiredSessionClaims(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.sub === "string" &&
    payload.sub.length > 0 &&
    typeof payload.email === "string" &&
    payload.email.length > 0 &&
    typeof payload.name === "string" &&
    payload.name.length > 0
  );
}

async function verifyToken(
  token: string,
  rawSecret: string | undefined,
  opts?: { audience?: string; rejectTenantAudience?: boolean },
): Promise<boolean> {
  if (!rawSecret || rawSecret.length < 32) {
    return false;
  }
  try {
    const secret = new TextEncoder().encode(rawSecret);
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      ...(opts?.audience ? { audience: opts.audience } : {}),
    });
    if (opts?.rejectTenantAudience && payload.aud === "tenant") {
      return false;
    }
    return hasRequiredSessionClaims(payload as Record<string, unknown>);
  } catch {
    return false;
  }
}

async function hasValidSession(request: NextRequest): Promise<boolean> {
  // Tenant cookies must strictly verify against TENANT_JWT_KEY with aud="tenant".
  const tenantToken = request.cookies.get(TENANT_SESSION_COOKIE)?.value;
  if (
    tenantToken &&
    (await verifyToken(tenantToken, process.env.TENANT_JWT_KEY?.trim(), {
      audience: "tenant",
    }))
  ) {
    return true;
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE)?.value;
  if (
    sessionToken &&
    (await verifyToken(sessionToken, process.env.AUTH_SECRET?.trim(), {
      rejectTenantAudience: true,
    }))
  ) {
    return true;
  }

  return false;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const configuredHosts = getConfiguredHosts();
  const host = getRequestHostname(request, configuredHosts);
  const { jarvisHost } = configuredHosts;
  const authenticated = await hasValidSession(request);

  const shellParam = request.nextUrl.searchParams.get("shell");
  const attachShellCookie = (response: NextResponse) => {
    if (
      (shellParam === "spatial" || shellParam === "legacy") &&
      (isJarvisProtectedPath(pathname) || pathname === "/login")
    ) {
      const destination = request.nextUrl.clone();
      destination.searchParams.delete("shell");
      const switched = NextResponse.redirect(destination);
      switched.cookies.set("jv_shell", shellParam, {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
        httpOnly: false,
      });
      return switched;
    }
    return response;
  };

  if (host === jarvisHost && authenticated && pathname === "/browser/test") {
    return NextResponse.redirect(new URL("/today", request.url));
  }
  if (host === jarvisHost && !authenticated && pathname === "/browser/test") {
    const token = request.cookies.get("__Host-jarvis-test")?.value;
    const api = process.env.FASTAPI_INTERNAL_URL;
    if (api && token && /^[a-zA-Z0-9_-]{43}$/.test(token)) {
      try {
        const result = await fetch(new URL("/api/auth/test/status", api), {
          headers: { cookie: "__Host-jarvis-test=" + token },
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        });
        if (result.ok && (await result.json()).authenticated === true)
          return attachShellCookie(NextResponse.next());
      } catch {
        /* A closed or unavailable window falls through to sign-in. */
      }
    }
  }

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
      return attachShellCookie(NextResponse.next());
    }
    if (pathname.startsWith("/admin")) {
      return NextResponse.redirect(
        new URL(authenticated ? "/today" : "/login", request.url),
      );
    }
    if (isJarvisProtectedPath(pathname) && !authenticated) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    return attachShellCookie(NextResponse.next());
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
    return attachShellCookie(NextResponse.next());
  }

  if (isJarvisProtectedPath(pathname) && !authenticated) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return attachShellCookie(NextResponse.next());
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|models|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|glb|gltf|ico)$).*)",
  ],
};
