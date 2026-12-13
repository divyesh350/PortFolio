/**
 * @file plane-hosts.ts
 * @description Resolves v13 plane hostnames and the tenant admin origin for redirects/cookies.
 */

import type { NextRequest } from "next/server";
import { resolveRequestOrigin } from "@/server/http/api-route";

export function getPlaneHosts() {
  return {
    appHost: (process.env.APP_HOST || "jarvis.mezudion.com").toLowerCase(),
    hqHost: (process.env.HQ_HOST || "hq.mezudion.com").toLowerCase(),
  };
}

/**
 * Returns the public origin where tenant Command Deck and `/api/jarvis/*` run.
 * When OAuth or admin UI starts on Owner HQ, post-login redirects must land here.
 */
export function resolveTenantAdminOrigin(request: NextRequest): string {
  const origin = resolveRequestOrigin(request);
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return origin;
  }

  const { appHost, hqHost } = getPlaneHosts();
  if (url.hostname.toLowerCase() === hqHost) {
    return `${url.protocol}//${appHost}`;
  }

  return origin;
}

export function buildAppHostUrl(
  request: NextRequest,
  pathname: string,
  search = "",
): URL {
  const { appHost } = getPlaneHosts();
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(":", "") ||
    "https";
  return new URL(`${pathname}${search}`, `${proto}://${appHost}`);
}
