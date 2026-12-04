/**
 * @file domain-guard.ts
 * @description Local runner copy of the Career Page URL policy.
 *              Refuses banned job-board aggregators (LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala)
 *              before Chrome or Stagehand ever navigates to a URL.
 *
 * @author Divyesh
 * @created 2026-11-27
 */

export const BANNED_AGGREGATOR_DOMAINS = [
  "linkedin.com",
  "naukri.com",
  "apna.co",
  "indeed.com",
  "glassdoor.com",
  "internshala.com",
] as const;

export function assertAllowedCareerPageUrl(rawUrl: string): {
  url: string;
  hostname: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  const bannedBrands = new Set([
    "linkedin",
    "naukri",
    "indeed",
    "glassdoor",
    "internshala",
  ]);
  const isBanned =
    BANNED_AGGREGATOR_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    ) ||
    labels.some(
      (label, idx) => idx < labels.length - 1 && bannedBrands.has(label),
    );
  if (isBanned) {
    throw new Error(
      `BLOCKED BY DOMAIN GUARD: "${host}" is a banned aggregator. Only direct career pages & clean ATS portals may open.`,
    );
  }

  return { url: parsed.toString(), hostname: host };
}

/** Session allowlist for an already approved browser application. */
export function isHostAllowedForSession(
  rawUrl: string,
  allowedHosts: readonly string[],
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return allowedHosts.some((allowed) => {
    const suffix = allowed.trim().toLowerCase().replace(/\.$/, "");
    return (
      suffix.length > 0 && (host === suffix || host.endsWith(`.${suffix}`))
    );
  });
}
