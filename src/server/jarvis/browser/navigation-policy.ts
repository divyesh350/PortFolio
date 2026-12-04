/**
 * @file navigation-policy.ts
 * @description Host allowlist for an approved browser application.
 *              Scout discovery stays on validateCareerPageUrl. This list is only
 *              for a session that already passed the per-site apply policy.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import type { BrowserSiteId } from "./constants";

const ATS_HOST_SUFFIXES = [
  "greenhouse.io",
  "lever.co",
  "ashbyhq.com",
  "myworkdayjobs.com",
  "smartrecruiters.com",
  "wellfound.com",
] as const;

export function allowedHostsForApply(
  site: BrowserSiteId,
  jobHostname: string,
): string[] {
  if (site === "naukri") return ["naukri.com"];
  if (site === "linkedin") return ["linkedin.com"];
  const host = jobHostname.trim().toLowerCase().replace(/\.$/, "");
  const hosts = new Set<string>();
  if (host) hosts.add(host);
  for (const suffix of ATS_HOST_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) hosts.add(suffix);
  }
  return [...hosts];
}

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
    if (!suffix) return false;
    return host === suffix || host.endsWith(`.${suffix}`);
  });
}
