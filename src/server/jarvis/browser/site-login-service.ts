/**
 * @file site-login-service.ts
 * @description Manages per-portal `SiteConnection` health, interactive live-view login
 *              wizards (Kernel primary), Cookie JSON Vault imports, live verification checks,
 *              and revocation. Keeps live view URLs strictly in Redis with short TTL.
 *
 * @responsibilities
 * - List redacted connection statuses for all `BROWSER_SITES`.
 * - Start interactive Kernel login wizard for portals requiring OTP/2FA.
 * - Verify authenticated session state and seal extracted portal cookies into 24h Vault.
 * - Test stored sessions headless via `remote_exec` verify scripts.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../circuit-breaker: getUpstashRedisClient
 * - ./constants: BROWSER_SITES, BrowserSiteId
 * - ./providers/kernel-provider: kernelProviderAdapter
 * - ./session-vault-service: readActiveVaultCookies, revokeVaultForSite, saveVaultEntry
 * - ./site-verifiers: getSiteLoginDescriptor
 *
 * @usedBy
 * - src/app/api/admin/browser/logins/route.ts
 * - src/app/api/admin/browser/logins/[site]/route.ts
 * - src/inngest/functions/browser-login-health.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";
import { BROWSER_SITES, type BrowserSiteId } from "./constants";
import { kernelProviderAdapter } from "./providers/kernel-provider";
import {
  DEFAULT_VAULT_TTL_MS,
  readActiveVaultCookies,
  revokeVaultForSite,
  saveVaultEntry,
} from "./session-vault-service";
import { getSiteLoginDescriptor } from "./site-verifiers";

const WIZARD_REDIS_PREFIX = "jarvis:browser:login-wizard:";

export interface SiteConnectionView {
  site: BrowserSiteId;
  label: string;
  loginUrl: string;
  assistOnly: boolean;
  requiresIndianIpHint: boolean;
  loginState: string;
  authMode: string;
  accountLabel: string | null;
  providerName: string | null;
  profileName: string | null;
  lastVerifiedAt: string | null;
  expiresAt: string | null;
  lastHealthCheckAt: string | null;
  lastError: string | null;
  hasActiveVault: boolean;
  wizardActive: boolean;
  wizardLiveUrl: string | null;
}

interface WizardRedisRecord {
  externalSessionId: string;
  liveViewUrl: string | null;
  startedAt: string;
}

const localWizardMap = new Map<string, WizardRedisRecord>();

async function readWizardState(
  site: BrowserSiteId,
): Promise<WizardRedisRecord | null> {
  const key = `${WIZARD_REDIS_PREFIX}${site}`;
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    try {
      const raw = await redis.get<unknown>(key);
      if (raw) {
        return typeof raw === "string"
          ? (JSON.parse(raw) as WizardRedisRecord)
          : (raw as WizardRedisRecord);
      }
    } catch {
      // Fallback to local
    }
  }
  return localWizardMap.get(site) ?? null;
}

async function saveWizardState(
  site: BrowserSiteId,
  data: WizardRedisRecord,
): Promise<void> {
  const key = `${WIZARD_REDIS_PREFIX}${site}`;
  localWizardMap.set(site, data);
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    await redis.set(key, JSON.stringify(data), { ex: 600 }).catch(() => {});
  }
}

async function clearWizardState(site: BrowserSiteId): Promise<void> {
  localWizardMap.delete(site);
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    await redis.del(`${WIZARD_REDIS_PREFIX}${site}`).catch(() => {});
  }
}

export async function listSiteConnections(): Promise<SiteConnectionView[]> {
  const prisma = getPrisma();
  const now = new Date();

  const [rows, activeVaults] = await Promise.all([
    prisma.siteConnection.findMany().catch(() => []),
    prisma.sessionVaultEntry
      .findMany({
        where: { revokedAt: null, expiresAt: { gt: now } },
        select: { site: true },
      })
      .catch(() => []),
  ]);

  const bySite = new Map(rows.map((r) => [r.site, r]));
  const vaultSites = new Set(activeVaults.map((v) => v.site));

  return Promise.all(
    BROWSER_SITES.map(async (site) => {
      const desc = getSiteLoginDescriptor(site);
      const row = bySite.get(site);
      const wizard = await readWizardState(site);
      return {
        site,
        label: desc.label,
        loginUrl: desc.loginUrl,
        assistOnly: desc.assistOnly,
        requiresIndianIpHint: desc.requiresIndianIpHint,
        loginState: row?.loginState ?? "unconfigured",
        authMode: row?.authMode ?? "none",
        accountLabel: row?.accountLabel ?? null,
        providerName: row?.providerName ?? null,
        profileName: row?.profileName ?? null,
        lastVerifiedAt: row?.lastVerifiedAt?.toISOString() ?? null,
        expiresAt: row?.expiresAt?.toISOString() ?? null,
        lastHealthCheckAt: row?.lastHealthCheckAt?.toISOString() ?? null,
        lastError: row?.lastError ?? null,
        hasActiveVault: vaultSites.has(site),
        wizardActive: Boolean(wizard),
        wizardLiveUrl: wizard?.liveViewUrl ?? null,
      };
    }),
  );
}

/**
 * Launches a Kernel interactive session at the portal's loginUrl so the admin
 * can enter password + OTP without exposing credentials directly.
 */
export async function startInteractiveLoginWizard(input: {
  site: BrowserSiteId;
  accountLabel?: string | null;
}): Promise<{ wizardActive: boolean; liveUrl: string | null }> {
  if (!(await kernelProviderAdapter.isConfigured())) {
    throw new Error(
      "Kernel API key is required on Connections before starting a live login wizard.",
    );
  }
  const desc = getSiteLoginDescriptor(input.site);
  const created = await kernelProviderAdapter.createSession!({
    site: input.site,
    profileName: `${input.site}-login`,
    timeoutSeconds: 600,
  });

  await kernelProviderAdapter.remoteExec!({
    externalSessionId: created.externalSessionId,
    code: `await page.goto(${JSON.stringify(desc.loginUrl)}, { waitUntil: "domcontentloaded", timeout: 20000 }); return { ok: true };`,
    timeoutSec: 25,
  });

  await saveWizardState(input.site, {
    externalSessionId: created.externalSessionId,
    liveViewUrl: created.liveViewUrl ?? null,
    startedAt: new Date().toISOString(),
  });

  await getPrisma().siteConnection.upsert({
    where: { tenantId_site: { tenantId: "default", site: input.site } },
    create: {
      site: input.site,
      loginState: "unconfigured",
      authMode: "profile",
      providerName: "kernel",
      profileName: `${input.site}-login`,
      accountLabel: input.accountLabel?.trim() || null,
    },
    update: {
      providerName: "kernel",
      profileName: `${input.site}-login`,
      ...(input.accountLabel !== undefined
        ? { accountLabel: input.accountLabel?.trim() || null }
        : {}),
    },
  });

  return {
    wizardActive: true,
    liveUrl: created.liveViewUrl ?? null,
  };
}

/**
 * Verifies login inside the running wizard browser, extracts portal cookies into the
 * 24h AES-256-GCM Session Vault, and closes the ephemeral wizard browser cleanly.
 */
export async function verifyWizardLogin(input: {
  site: BrowserSiteId;
  accountLabel?: string | null;
}): Promise<{ verified: boolean; detail: string; expiresAt: string | null }> {
  const wizard = await readWizardState(input.site);
  if (!wizard) {
    throw new Error("No active login wizard session found for this portal.");
  }

  const desc = getSiteLoginDescriptor(input.site);
  const script = `
const checkFn = async () => {
  ${desc.verifyScript.replace("const cookies = __COOKIES__;", "const cookies = [];")}
};
const verified = await checkFn();
const cookies = await context.cookies().catch(() => []);
return { ...verified, cookies };
`;

  try {
    const execRes = await kernelProviderAdapter.remoteExec!({
      externalSessionId: wizard.externalSessionId,
      code: script,
      timeoutSec: 30,
    });

    const resultObj =
      execRes.result && typeof execRes.result === "object"
        ? (execRes.result as {
            authenticated?: boolean;
            cookies?: unknown[];
            url?: string;
          })
        : null;

    if (!execRes.success || !resultObj?.authenticated) {
      const msg =
        "Portal still shows a login wall. Finish signing in inside the viewer and try again.";
      await getPrisma().siteConnection.upsert({
        where: { tenantId_site: { tenantId: "default", site: input.site } },
        create: {
          site: input.site,
          loginState: "expired",
          lastHealthCheckAt: new Date(),
          lastError: msg,
        },
        update: {
          loginState: "expired",
          lastHealthCheckAt: new Date(),
          lastError: msg,
        },
      });
      return { verified: false, detail: msg, expiresAt: null };
    }

    const extractedCookies = Array.isArray(resultObj.cookies)
      ? resultObj.cookies
      : [];
    if (extractedCookies.length > 0 && desc.cookieDomains.length > 0) {
      const saved = await saveVaultEntry({
        site: input.site,
        cookies: extractedCookies,
        accountLabel: input.accountLabel,
      });
      return {
        verified: true,
        detail: `Verified and encrypted ${saved.cookieCount} cookies into 24h Vault.`,
        expiresAt: saved.expiresAt.toISOString(),
      };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEFAULT_VAULT_TTL_MS);
    await getPrisma().siteConnection.upsert({
      where: { tenantId_site: { tenantId: "default", site: input.site } },
      create: {
        site: input.site,
        loginState: "verified",
        authMode: "profile",
        providerName: "kernel",
        lastVerifiedAt: now,
        lastHealthCheckAt: now,
        expiresAt,
        lastError: null,
      },
      update: {
        loginState: "verified",
        lastVerifiedAt: now,
        lastHealthCheckAt: now,
        expiresAt,
        lastError: null,
      },
    });
    return {
      verified: true,
      detail: "Login verified cleanly.",
      expiresAt: expiresAt.toISOString(),
    };
  } finally {
    await kernelProviderAdapter.stopSession!(wizard.externalSessionId);
    await clearWizardState(input.site);
  }
}

/**
 * Headlessly tests an existing Session Vault / connection via Kernel `remote_exec`.
 */
export async function testSiteConnection(
  site: BrowserSiteId,
): Promise<{ ok: boolean; loginState: string; detail: string }> {
  const now = new Date();
  const prisma = getPrisma();
  const desc = getSiteLoginDescriptor(site);

  if (site === "ats") {
    await prisma.siteConnection.upsert({
      where: { tenantId_site: { tenantId: "default", site } },
      create: {
        site,
        loginState: "verified",
        authMode: "none",
        lastVerifiedAt: now,
        lastHealthCheckAt: now,
      },
      update: {
        loginState: "verified",
        lastHealthCheckAt: now,
        lastError: null,
      },
    });
    return {
      ok: true,
      loginState: "verified",
      detail: "Direct ATS portals do not require persistent portal cookies.",
    };
  }

  const cookies = await readActiveVaultCookies(site, { now });
  if (!cookies || cookies.length === 0) {
    const msg =
      "No active 24h Session Vault found. Reconnect or import cookies.";
    await prisma.siteConnection.upsert({
      where: { tenantId_site: { tenantId: "default", site } },
      create: {
        site,
        loginState: "expired",
        lastHealthCheckAt: now,
        lastError: msg,
      },
      update: {
        loginState: "expired",
        lastHealthCheckAt: now,
        lastError: msg,
      },
    });
    return { ok: false, loginState: "expired", detail: msg };
  }

  if (!(await kernelProviderAdapter.isConfigured())) {
    await prisma.siteConnection.update({
      where: { tenantId_site: { tenantId: "default", site } },
      data: { lastHealthCheckAt: now, lastError: null },
    });
    return {
      ok: true,
      loginState: "verified",
      detail:
        "Encrypted 24h vault present (Kernel key not set for headless replay test).",
    };
  }

  const session = await kernelProviderAdapter.createSession!({
    site,
    timeoutSeconds: 120,
  });

  try {
    const script = desc.verifyScript.replace(
      "__COOKIES__",
      JSON.stringify(cookies),
    );
    const res = await kernelProviderAdapter.remoteExec!({
      externalSessionId: session.externalSessionId,
      code: script,
      timeoutSec: 25,
    });
    const obj =
      res.result && typeof res.result === "object"
        ? (res.result as { authenticated?: boolean })
        : null;
    const ok = Boolean(res.success && obj?.authenticated);
    const nextState = ok ? "verified" : "expired";
    const detail = ok
      ? "Verified active authenticated session cleanly."
      : "Portal session expired or returned a login wall.";

    await prisma.siteConnection.upsert({
      where: { tenantId_site: { tenantId: "default", site } },
      create: {
        site,
        loginState: nextState,
        lastHealthCheckAt: now,
        ...(ok
          ? { lastVerifiedAt: now, lastError: null }
          : { lastError: detail }),
      },
      update: {
        loginState: nextState,
        lastHealthCheckAt: now,
        ...(ok
          ? { lastVerifiedAt: now, lastError: null }
          : { lastError: detail }),
      },
    });
    return { ok, loginState: nextState, detail };
  } finally {
    await kernelProviderAdapter.stopSession!(session.externalSessionId);
  }
}

export async function revokeSiteConnection(site: BrowserSiteId) {
  const wizard = await readWizardState(site);
  if (wizard) {
    await kernelProviderAdapter.stopSession!(wizard.externalSessionId).catch(
      () => {},
    );
    await clearWizardState(site);
  }
  return revokeVaultForSite(site);
}
