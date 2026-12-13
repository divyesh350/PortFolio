/**
 * @file plane-hosts.ts
 * @description Resolves v13 plane hostnames and the tenant admin origin for redirects/cookies.
 */

import type { NextRequest } from "next/server";
import { resolveRequestOrigin } from "@/server/http/api-route";

export function getPlaneHosts() {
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
  const { publicHost, hqHost } = getPlaneHosts();
  return publicHost === hqHost;
}

/**
 * Returns the origin for post-OAuth admin redirects.
 * Tenants on `jarvis` stay on jarvis; owner on merged `divyesh` stays on divyesh.
 * Legacy dedicated `hq.*` subdomain still redirects to `APP_HOST`.
 */
export function resolveTenantAdminOrigin(request: NextRequest): string {
  const origin = resolveRequestOrigin(request);
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return origin;
  }

  const { appHost, hqHost, publicHost } = getPlaneHosts();
  const hostname = url.hostname.toLowerCase();

  if (hostname === hqHost && hqHost !== publicHost) {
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
