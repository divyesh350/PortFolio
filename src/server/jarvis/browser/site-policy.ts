/**
 * @file site-policy.ts
 * @description Per-site browser apply policy. Job Scout still refuses aggregators.
 *              An approved application may open Naukri or LinkedIn only when that
 *              site's mode, risk acknowledgement, cap, and kill switch allow it.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { validateCareerPageUrl } from "../jobs/domain-policy";
import {
  BROWSER_PROVIDERS,
  BROWSER_SITE_MODES,
  BROWSER_SITES,
  DEFAULT_SITE_POLICY,
  unitsForSessionMinutes,
  type BrowserProviderName,
  type BrowserSiteId,
  type BrowserSiteMode,
} from "./constants";
import { allowedHostsForApply } from "./navigation-policy";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface BrowserSiteConfigRecord {
  site: BrowserSiteId;
  mode: BrowserSiteMode;
  dailyCap: number;
  provider: BrowserProviderName;
  profileName: string | null;
  riskAckAt: Date | null;
  autoPausedAt: Date | null;
  autoPauseReason: string | null;
}

export interface ApplyPolicySettings {
  browserKillSwitch: boolean;
  browserMonthlyUnitCap: number;
  browserSessionMinutes: number;
}

export interface ApplyPolicyDecision {
  ok: boolean;
  reason?: string;
  site?: BrowserSiteId;
  mode?: BrowserSiteMode;
  provider?: BrowserProviderName;
  profileName?: string | null;
  allowedHosts?: string[];
  canonicalUrl?: string;
  capRemaining?: number;
  unitsEstimate?: number;
}

export function startOfIstDay(now = new Date()): Date {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - IST_OFFSET_MS);
}

export function istYearMonth(now = new Date()): string {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${month}`;
}

export function classifyApplySite(rawUrl: string): {
  site: BrowserSiteId | null;
  hostname: string;
  canonicalUrl: string;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      site: null,
      hostname: "",
      canonicalUrl: "",
      reason: "Invalid URL.",
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      site: null,
      hostname: parsed.hostname,
      canonicalUrl: "",
      reason: "Only http(s) job URLs can be opened.",
    };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) {
    return { site: "linkedin", hostname, canonicalUrl: parsed.toString() };
  }
  if (hostname === "naukri.com" || hostname.endsWith(".naukri.com")) {
    return { site: "naukri", hostname, canonicalUrl: parsed.toString() };
  }
  if (hostname === "instahyre.com" || hostname.endsWith(".instahyre.com")) {
    return { site: "instahyre", hostname, canonicalUrl: parsed.toString() };
  }
  if (hostname === "hirist.tech" || hostname.endsWith(".hirist.tech")) {
    return { site: "hirist", hostname, canonicalUrl: parsed.toString() };
  }
  const career = validateCareerPageUrl(parsed.toString());
  if (!career.allowed) {
    return {
      site: null,
      hostname,
      canonicalUrl: parsed.toString(),
      reason: career.reason || "That site is not an approved apply target.",
    };
  }
  return {
    site: "ats",
    hostname,
    canonicalUrl: career.canonicalUrl || parsed.toString(),
  };
}

export function normalizeBrowserSiteConfig(
  site: BrowserSiteId,
  raw?: Partial<BrowserSiteConfigRecord> | null,
): BrowserSiteConfigRecord {
  const defaults = DEFAULT_SITE_POLICY[site];
  const mode = BROWSER_SITE_MODES.includes(raw?.mode as BrowserSiteMode)
    ? (raw?.mode as BrowserSiteMode)
    : defaults.mode;
  const provider = BROWSER_PROVIDERS.includes(
    raw?.provider as BrowserProviderName,
  )
    ? (raw?.provider as BrowserProviderName)
    : defaults.provider;
  const dailyCap = clampCap(raw?.dailyCap, defaults.dailyCap);
  return {
    site,
    mode: site === "linkedin" && mode === "auto_with_review" ? "off" : mode,
    dailyCap,
    provider,
    profileName: raw?.profileName?.trim() || null,
    riskAckAt: raw?.riskAckAt ?? null,
    autoPausedAt: raw?.autoPausedAt ?? null,
    autoPauseReason: raw?.autoPauseReason ?? null,
  };
}

function clampCap(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(50, Math.floor(value)));
}

export function validateSiteConfigSave(input: {
  site: string;
  mode: string;
  dailyCap: number;
  provider: string;
  profileName?: string | null;
  riskAcknowledged?: boolean;
  existingRiskAckAt?: Date | null;
}):
  { ok: true; record: BrowserSiteConfigRecord } | { ok: false; error: string } {
  if (!BROWSER_SITES.includes(input.site as BrowserSiteId)) {
    return { ok: false, error: "Unknown site." };
  }
  const site = input.site as BrowserSiteId;
  if (!BROWSER_SITE_MODES.includes(input.mode as BrowserSiteMode)) {
    return {
      ok: false,
      error: "Mode must be off, assist, or auto_with_review.",
    };
  }
  const mode = input.mode as BrowserSiteMode;
  if (site === "linkedin" && mode === "auto_with_review") {
    return {
      ok: false,
      error: "LinkedIn stays assist-only. Auto-apply cannot be saved.",
    };
  }
  if (
    (site === "naukri" ||
      site === "instahyre" ||
      site === "hirist" ||
      site === "linkedin") &&
    mode !== "off" &&
    !input.riskAcknowledged
  ) {
    return {
      ok: false,
      error: `Acknowledge the ${site} risk note before turning this site on.`,
    };
  }
  if (!BROWSER_PROVIDERS.includes(input.provider as BrowserProviderName)) {
    return {
      ok: false,
      error: "Provider must be smart, kernel, anchor, browserless, or local.",
    };
  }
  const riskAckAt =
    mode === "off"
      ? (input.existingRiskAckAt ?? null)
      : input.riskAcknowledged
        ? (input.existingRiskAckAt ?? new Date())
        : null;
  return {
    ok: true,
    record: normalizeBrowserSiteConfig(site, {
      site,
      mode,
      dailyCap: input.dailyCap,
      provider: input.provider as BrowserProviderName,
      profileName: input.profileName ?? null,
      riskAckAt,
      autoPausedAt: null,
      autoPauseReason: null,
    }),
  };
}

export function evaluateApplyPolicy(input: {
  rawUrl: string;
  settings: ApplyPolicySettings;
  sites: BrowserSiteConfigRecord[];
  sessionsStartedToday: number;
  unitsUsedThisMonth: number;
}): ApplyPolicyDecision {
  if (input.settings.browserKillSwitch) {
    return {
      ok: false,
      reason: "The browser kill switch is on. Turn it off on Career first.",
    };
  }
  const classified = classifyApplySite(input.rawUrl);
  if (!classified.site) {
    return {
      ok: false,
      reason: classified.reason || "That URL cannot be opened.",
    };
  }
  const config =
    input.sites.find((row) => row.site === classified.site) ??
    normalizeBrowserSiteConfig(classified.site);
  if (config.mode === "off") {
    return {
      ok: false,
      site: classified.site,
      reason: `${classified.site} apply is off. Turn it on in Preferences.`,
    };
  }
  if (config.autoPausedAt) {
    return {
      ok: false,
      site: classified.site,
      reason:
        config.autoPauseReason ||
        `${classified.site} is paused after repeated blocks.`,
    };
  }
  if (
    (classified.site === "naukri" || classified.site === "linkedin") &&
    !config.riskAckAt
  ) {
    return {
      ok: false,
      site: classified.site,
      reason: `${classified.site} needs a risk acknowledgement in Preferences.`,
    };
  }
  if (classified.site === "linkedin" && config.mode === "auto_with_review") {
    return {
      ok: false,
      site: "linkedin",
      reason: "LinkedIn cannot auto-apply.",
    };
  }
  if (input.sessionsStartedToday >= config.dailyCap) {
    return {
      ok: false,
      site: classified.site,
      capRemaining: 0,
      reason: `${classified.site} daily cap (${config.dailyCap}) is used up.`,
    };
  }
  const unitsEstimate = unitsForSessionMinutes(
    input.settings.browserSessionMinutes,
  );
  if (
    input.unitsUsedThisMonth + unitsEstimate >
    input.settings.browserMonthlyUnitCap
  ) {
    return {
      ok: false,
      site: classified.site,
      unitsEstimate,
      reason: "Monthly browser unit budget is exhausted.",
    };
  }
  return {
    ok: true,
    site: classified.site,
    mode: config.mode,
    provider: config.provider,
    profileName: config.profileName,
    allowedHosts: allowedHostsForApply(classified.site, classified.hostname),
    canonicalUrl: classified.canonicalUrl,
    capRemaining: config.dailyCap - input.sessionsStartedToday,
    unitsEstimate,
  };
}

export function shouldAutoPauseSite(recentErrorKinds: string[]): boolean {
  return (
    recentErrorKinds.length >= 2 &&
    recentErrorKinds.slice(0, 2).every((kind) => kind === "blocked")
  );
}
