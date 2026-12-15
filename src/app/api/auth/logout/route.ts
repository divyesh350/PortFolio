import {
  getFastApiBaseUrl,
  proxyRequestToFastApi,
  SESSION_COOKIE,
} from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

function resolveSharedCookieDomain(hostHeader: string): string | undefined {
  const host = hostHeader.split(":")[0]?.trim().toLowerCase() ?? "";
  if (!host || host === "localhost" || host === "127.0.0.1") {
    return undefined;
  }
  const publicHost = (
    process.env.PUBLIC_HOST || "divyesh.mezudion.com"
  ).toLowerCase();
  const jarvisHost = (
    process.env.JARVIS_HOST || "jarvis.mezudion.com"
  ).toLowerCase();
  const pubParts = publicHost.split(".").reverse();
  const jarvisParts = jarvisHost.split(".").reverse();
  const common: string[] = [];
  for (let i = 0; i < Math.min(pubParts.length, jarvisParts.length); i++) {
    const part = pubParts[i];
    if (part && part === jarvisParts[i]) {
      common.push(part);
    } else {
      break;
    }
  }
  if (common.length < 2) return undefined;
  const parent = common.reverse().join(".");
  const dotted = `.${parent}`;
  return host === parent || host.endsWith(dotted) ? dotted : undefined;
}

export async function POST(request: NextRequest) {
  if (getFastApiBaseUrl()) {
    return proxyRequestToFastApi(request, "/api/auth/logout");
  }

  const accept = request.headers.get("accept") ?? "";
  const wantsJson =
    accept.includes("application/json") && !accept.includes("text/html");
  const referer = request.headers.get("referer") ?? "";
  const host =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    "";
  const jarvisHost = (
    process.env.JARVIS_HOST || "jarvis.mezudion.com"
  ).toLowerCase();
  const hostname = host.split(":")[0]?.trim().toLowerCase() ?? "";
  const loginPath =
    hostname === jarvisHost && !referer.includes("/admin")
      ? "/login"
      : "/admin/login";

  const response = wantsJson
    ? NextResponse.json({ success: true })
    : NextResponse.redirect(new URL(loginPath, request.url), 303);

  const sharedDomain = resolveSharedCookieDomain(host);
  for (const name of [
    SESSION_COOKIE,
    "__Host-jv_t",
    "__Host-jv_o",
    "oauth_state",
  ]) {
    response.cookies.delete({ name, path: "/" });
    if (sharedDomain && !name.startsWith("__Host-")) {
      response.cookies.delete({ name, path: "/", domain: sharedDomain });
    }
  }
  return response;
}
