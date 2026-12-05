/**
 * @file constants.ts
 * @description Shared browser-agent and Places constants for JARVIS v9.1 Addendum A.
 *              Status names, site tiers, and region lists live here so the worker
 *              contract and the admin UI cannot drift apart.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export const BROWSER_SESSION_STATUSES = [
  "queued",
  "connecting",
  "logging_in",
  "needs_human",
  "filling",
  "review",
  "submitting",
  "submitted",
  "failed",
  "cancelled",
  "expired",
] as const;

export type BrowserSessionStatus = (typeof BROWSER_SESSION_STATUSES)[number];

export const BROWSER_TERMINAL_STATUSES = [
  "submitted",
  "failed",
  "cancelled",
  "expired",
] as const satisfies readonly BrowserSessionStatus[];

export const BROWSER_ERROR_KINDS = [
  "connect_failed",
  "login_required",
  "blocked",
  "form_unknown",
  "timeout",
  "site_changed",
] as const;

export type BrowserErrorKind = (typeof BROWSER_ERROR_KINDS)[number];

export const BROWSER_SITES = [
  "ats",
  "naukri",
  "instahyre",
  "hirist",
  "linkedin",
] as const;
export type BrowserSiteId = (typeof BROWSER_SITES)[number];

export const BROWSER_SITE_MODES = [
  "off",
  "assist",
  "auto_with_review",
] as const;
export type BrowserSiteMode = (typeof BROWSER_SITE_MODES)[number];

export const BROWSER_PROVIDERS = [
  "smart",
  "kernel",
  "anchor",
  "browserless",
  "local",
] as const;
export type BrowserProviderName = (typeof BROWSER_PROVIDERS)[number];

export const BROWSERLESS_REGIONS = ["sfo", "lon", "ams"] as const;
export type BrowserlessRegion = (typeof BROWSERLESS_REGIONS)[number];

export const PLACES_AUTH_MODES = ["api_key", "oauth", "auto"] as const;
export type PlacesAuthMode = (typeof PLACES_AUTH_MODES)[number];

export const DEFAULT_BROWSERLESS_REGION: BrowserlessRegion = "lon";
export const DEFAULT_BROWSER_SESSION_MINUTES = 10;
export const DEFAULT_BROWSER_MONTHLY_UNIT_CAP = 15000;
export const DEFAULT_PLACES_AUTH_MODE: PlacesAuthMode = "api_key";

export const DEFAULT_SITE_POLICY: Record<
  BrowserSiteId,
  { mode: BrowserSiteMode; dailyCap: number; provider: BrowserProviderName }
> = {
  ats: { mode: "off", dailyCap: 10, provider: "smart" },
  naukri: { mode: "off", dailyCap: 5, provider: "smart" },
  instahyre: { mode: "off", dailyCap: 5, provider: "smart" },
  hirist: { mode: "off", dailyCap: 5, provider: "smart" },
  linkedin: { mode: "off", dailyCap: 3, provider: "local" },
};

export const BROWSER_LIVE_URL_PREFIX = "jarvis:browser:live-url:";
export const BROWSER_COMMAND_PREFIX = "jarvis:browser:cmd:";

export function isTerminalBrowserStatus(status: string): boolean {
  return (BROWSER_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function unitsForSessionMinutes(minutes: number): number {
  const safe = Number.isFinite(minutes)
    ? minutes
    : DEFAULT_BROWSER_SESSION_MINUTES;
  return Math.max(1, Math.ceil(safe * 2));
}
