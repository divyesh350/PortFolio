/**
 * @file domain-policy.ts
 * @description Shared URL domain enforcement policy and ATS detector for Project JARVIS v5
 *              Job Scout and isolated MacBook Stagehand Auto-Apply Runner.
 *              Strictly permits direct company career pages & ATS portals while blocking
 *              banned job-board aggregators (LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala).
 *
 * @responsibilities
 * - Enforce hostname/subdomain allow/block policy across all Job Scout searches and local runner runs.
 * - Detect canonical ATS platform (`greenhouse`, `lever`, `ashby`, `workday`, `smartrecruiters`, `wellfound`, `direct`).
 * - Normalize canonical URLs (stripping UTM/tracking params) and compute deterministic SHA-256 `urlHash`.
 *
 * @dependencies
 * - node:crypto: createHash
 *
 * @usedBy
 * - src/server/jarvis/jobs/job-scout.ts
 * - src/app/api/jarvis/jobs/runner/queue/route.ts
 * - scripts/job-runner/src/domain-guard.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { createHash } from "node:crypto";

export const BANNED_AGGREGATOR_DOMAINS = [
  "linkedin.com",
  "naukri.com",
  "apna.co",
  "indeed.com",
  "glassdoor.com",
  "internshala.com",
] as const;

export type AtsPlatformType =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workday"
  | "smartrecruiters"
  | "wellfound"
  | "direct";

const TRACKING_QUERY_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gh_src",
  "lever-source",
  "ref",
  "referer",
  "referrer",
  "fbclid",
  "gclid",
]);

export interface DomainValidationResult {
  allowed: boolean;
  hostname: string;
  atsPlatform: AtsPlatformType;
  canonicalUrl: string;
  urlHash: string;
  reason?: string;
}

export function normalizeCanonicalJobUrl(rawUrl: string): string {
  const url = new URL(rawUrl.trim());
  url.hash = "";
  const kept = new URLSearchParams();
  const sortedKeys = Array.from(url.searchParams.keys()).sort();
  for (const key of sortedKeys) {
    if (!TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
      for (const val of url.searchParams.getAll(key)) {
        kept.append(key, val);
      }
    }
  }
  const query = kept.toString();
  url.search = query ? `?${query}` : "";
  return url.toString();
}

export function computeCanonicalUrlHash(canonicalUrl: string): string {
  return createHash("sha256").update(canonicalUrl).digest("hex");
}

export function detectAtsPlatform(hostname: string): AtsPlatformType {
  const host = hostname.toLowerCase();
  if (host.includes("greenhouse.io")) return "greenhouse";
  if (host.includes("lever.co")) return "lever";
  if (host.includes("ashbyhq.com")) return "ashby";
  if (host.includes("myworkdayjobs.com") || host.includes("workday.com")) {
    return "workday";
  }
  if (host.includes("smartrecruiters.com")) return "smartrecruiters";
  if (host.includes("wellfound.com") || host.includes("angel.co")) {
    return "wellfound";
  }
  return "direct";
}

export function isBannedAggregatorHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (
    BANNED_AGGREGATOR_DOMAINS.some(
      (banned) => host === banned || host.endsWith(`.${banned}`),
    )
  ) {
    return true;
  }
  // Also catch regional ccTLD aggregators like glassdoor.co.in / indeed.co.uk
  const labels = host.split(".");
  const bannedBrands = new Set([
    "linkedin",
    "naukri",
    "indeed",
    "glassdoor",
    "internshala",
  ]);
  return labels.some(
    (label, idx) => idx < labels.length - 1 && bannedBrands.has(label),
  );
}

/**
 * Validates that a candidate application URL is HTTPS/HTTP, parses cleanly,
 * does not belong to any banned job-board aggregator, and classifies its ATS platform.
 */
export function validateCareerPageUrl(rawUrl: string): DomainValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      allowed: false,
      hostname: "",
      atsPlatform: "direct",
      canonicalUrl: "",
      urlHash: "",
      reason: "Invalid URL syntax",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      allowed: false,
      hostname: parsed.hostname,
      atsPlatform: "direct",
      canonicalUrl: "",
      urlHash: "",
      reason: `Unsupported URL scheme: ${parsed.protocol}`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isBannedAggregatorHostname(hostname)) {
    return {
      allowed: false,
      hostname,
      atsPlatform: "direct",
      canonicalUrl: parsed.toString(),
      urlHash: "",
      reason: `Blocked aggregator domain (${hostname}). Only direct company career pages & ATS portals are allowed.`,
    };
  }

  const canonicalUrl = normalizeCanonicalJobUrl(parsed.toString());
  const urlHash = computeCanonicalUrlHash(canonicalUrl);
  const atsPlatform = detectAtsPlatform(hostname);

  return {
    allowed: true,
    hostname,
    atsPlatform,
    canonicalUrl,
    urlHash,
  };
}
