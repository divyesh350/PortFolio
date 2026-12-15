/**
 * @file host-urls.ts
 * @description Resolves cross-host URLs between `divyesh.mezudion.com` (Portfolio + Admin)
 *              and `jarvis.mezudion.com` (JARVIS Platform), with local dev fallback.
 */

export function resolveJarvisAppUrl(
  rawHostHeader: string | null | undefined,
  path = "/chat",
): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const hostname = (rawHostHeader ?? "").split(":")[0]?.trim().toLowerCase();
  const publicHost = (
    process.env.PUBLIC_HOST || "divyesh.mezudion.com"
  ).toLowerCase();
  const jarvisHost = (
    process.env.JARVIS_HOST ||
    process.env.APP_HOST ||
    "jarvis.mezudion.com"
  ).toLowerCase();

  if (hostname === publicHost || hostname === jarvisHost) {
    return `https://${jarvisHost}${cleanPath}`;
  }

  return cleanPath;
}

export function resolvePortfolioAdminUrl(
  rawHostHeader: string | null | undefined,
  path = "/admin",
): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const hostname = (rawHostHeader ?? "").split(":")[0]?.trim().toLowerCase();
  const publicHost = (
    process.env.PUBLIC_HOST || "divyesh.mezudion.com"
  ).toLowerCase();
  const jarvisHost = (
    process.env.JARVIS_HOST ||
    process.env.APP_HOST ||
    "jarvis.mezudion.com"
  ).toLowerCase();

  if (hostname === publicHost || hostname === jarvisHost) {
    return `https://${publicHost}${cleanPath}`;
  }

  return cleanPath;
}
