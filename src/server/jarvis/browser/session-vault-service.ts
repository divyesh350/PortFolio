/**
 * @file session-vault-service.ts
 * @description AES-256-GCM 24h Session Vault storing domain-filtered portal cookies
 *              (max 64 KB) for Naukri, Instahyre, Hirist.tech, and LinkedIn (assist-only).
 *              Clamps expiry strictly to `min(now + 24h, earliestPositiveCookieExpiry)`
 *              and never exposes plaintext cookies to admin API responses or logs.
 *
 * @responsibilities
 * - Filter imported cookies strictly to target portal domains.
 * - Enforce max 64 KB serialized cookie payload cap.
 * - Encrypt/decrypt cookies with AES-256-GCM (`AUTH_SECRET`).
 * - Save, read, revoke, and sweep expired SessionVaultEntry rows & sync `SiteConnection`.
 *
 * @dependencies
 * - @/server/crypto/provider-encryption: encryptSecret, decryptSecret
 * - @/server/db/prisma: getPrisma
 * - ./constants: BrowserSiteId
 * - ./site-verifiers: getSiteLoginDescriptor
 *
 * @usedBy
 * - src/server/jarvis/browser/site-login-service.ts
 * - src/inngest/functions/browser-login-health.ts
 * - tests/jarvis-v10-session-vault.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import type { BrowserSiteId } from "./constants";
import { getSiteLoginDescriptor } from "./site-verifiers";

export const MAX_VAULT_PAYLOAD_BYTES = 64 * 1024;
export const DEFAULT_VAULT_TTL_MS = 24 * 60 * 60 * 1000;

export interface VaultCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  expires?: number;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export interface VaultSaveSummary {
  id: string;
  site: BrowserSiteId;
  cookieCount: number;
  payloadBytes: number;
  expiresAt: Date;
}

/**
 * Normalizes a cookie's domain and checks whether it belongs to the target site's allowlist.
 */
export function isCookieDomainAllowedForSite(
  cookieDomain: string,
  site: BrowserSiteId,
): boolean {
  const cleanHost = cookieDomain.trim().replace(/^\.+/, "").toLowerCase();
  if (!cleanHost) return false;
  const descriptor = getSiteLoginDescriptor(site);
  if (descriptor.cookieDomains.length === 0) {
    return true;
  }
  return descriptor.cookieDomains.some(
    (allowed) => cleanHost === allowed || cleanHost.endsWith(`.${allowed}`),
  );
}

/**
 * Strips any cookie outside the portal domain allowlist and normalizes fields cleanly.
 */
export function filterCookiesForSite(
  rawCookies: unknown[],
  site: BrowserSiteId,
): VaultCookie[] {
  const out: VaultCookie[] = [];
  for (const raw of rawCookies) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const value = typeof rec.value === "string" ? rec.value : "";
    const domain = typeof rec.domain === "string" ? rec.domain.trim() : "";
    if (!name || !value || !domain) continue;
    if (!isCookieDomainAllowedForSite(domain, site)) continue;

    const rawExp =
      typeof rec.expires === "number"
        ? rec.expires
        : typeof rec.expirationDate === "number"
          ? rec.expirationDate
          : undefined;

    const sameSiteRaw =
      typeof rec.sameSite === "string" ? rec.sameSite.toLowerCase() : "";
    const sameSite: VaultCookie["sameSite"] =
      sameSiteRaw === "strict"
        ? "Strict"
        : sameSiteRaw === "none" || sameSiteRaw === "no_restriction"
          ? "None"
          : "Lax";

    out.push({
      name,
      value,
      domain,
      path: typeof rec.path === "string" && rec.path ? rec.path : "/",
      ...(rawExp !== undefined && Number.isFinite(rawExp) && rawExp > 0
        ? { expires: Math.round(rawExp) }
        : {}),
      ...(typeof rec.httpOnly === "boolean" ? { httpOnly: rec.httpOnly } : {}),
      ...(typeof rec.secure === "boolean" ? { secure: rec.secure } : {}),
      sameSite,
    });
  }
  return out;
}

/**
 * Computes vault expiry clamped strictly to `min(now + 24h, earliestPositiveCookieExpiry)`.
 */
export function computeVaultExpiry(
  cookies: VaultCookie[],
  now: Date = new Date(),
): Date {
  const maxAllowed = now.getTime() + DEFAULT_VAULT_TTL_MS;
  let earliest = maxAllowed;
  const nowSec = Math.floor(now.getTime() / 1000);

  for (const c of cookies) {
    if (
      typeof c.expires === "number" &&
      Number.isFinite(c.expires) &&
      c.expires > 0
    ) {
      // Handle ms timestamps defensively if > 10^12
      const expMs = c.expires > 1e12 ? c.expires : c.expires * 1000;
      if (c.expires > nowSec || expMs > now.getTime()) {
        if (expMs < earliest) {
          earliest = expMs;
        }
      }
    }
  }

  // Clamp floor at now + 60s if a valid cookie wasn't already expired
  return new Date(
    Math.max(now.getTime() + 60_000, Math.min(maxAllowed, earliest)),
  );
}

/**
 * Validates, filters, encrypts, and stores a 24h cookie vault entry for `site`.
 */
export async function saveVaultEntry(input: {
  site: BrowserSiteId;
  cookies: unknown[];
  accountLabel?: string | null;
  now?: Date;
  secretOverride?: string;
}): Promise<VaultSaveSummary> {
  const now = input.now ?? new Date();
  const filtered = filterCookiesForSite(input.cookies, input.site);
  if (filtered.length === 0) {
    throw new Error(
      `No valid cookies matched the ${input.site} domain allowlist.`,
    );
  }

  const serialized = JSON.stringify(filtered);
  const payloadBytes = Buffer.byteLength(serialized, "utf8");
  if (payloadBytes > MAX_VAULT_PAYLOAD_BYTES) {
    throw new Error(
      `Cookie vault payload (${payloadBytes} bytes) exceeds 64 KB limit.`,
    );
  }

  const expiresAt = computeVaultExpiry(filtered, now);
  const encrypted = encryptSecret(serialized, input.secretOverride);
  const descriptor = getSiteLoginDescriptor(input.site);
  const domainFilter = descriptor.cookieDomains.join(",") || "*";

  const prisma = getPrisma();
  const conn = await prisma.siteConnection.upsert({
    where: { tenantId_site: { tenantId: "default", site: input.site } },
    create: {
      site: input.site,
      loginState: "verified",
      authMode: "session_vault",
      accountLabel: input.accountLabel?.trim() || null,
      lastVerifiedAt: now,
      expiresAt,
      lastError: null,
    },
    update: {
      loginState: "verified",
      authMode: "session_vault",
      ...(input.accountLabel !== undefined
        ? { accountLabel: input.accountLabel?.trim() || null }
        : {}),
      lastVerifiedAt: now,
      expiresAt,
      lastError: null,
    },
  });

  await prisma.sessionVaultEntry.updateMany({
    where: { site: input.site, revokedAt: null },
    data: { revokedAt: now },
  });

  const entry = await prisma.sessionVaultEntry.create({
    data: {
      site: input.site,
      siteConnectionId: conn.id,
      domainFilter,
      encryptedPayload: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      cookieCount: filtered.length,
      payloadBytes,
      expiresAt,
    },
  });

  return {
    id: entry.id,
    site: input.site,
    cookieCount: filtered.length,
    payloadBytes,
    expiresAt,
  };
}

/**
 * Reads and decrypts active cookies for `site` (returns `null` if revoked or expired).
 */
export async function readActiveVaultCookies(
  site: BrowserSiteId,
  options?: { now?: Date; secretOverride?: string },
): Promise<VaultCookie[] | null> {
  const now = options?.now ?? new Date();
  const prisma = getPrisma();
  const entry = await prisma.sessionVaultEntry.findFirst({
    where: {
      site,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!entry) return null;

  const plaintext = decryptSecret(
    {
      ciphertext: entry.encryptedPayload,
      iv: entry.iv,
      authTag: entry.authTag,
    },
    options?.secretOverride,
  );
  const parsed = JSON.parse(plaintext) as VaultCookie[];
  await prisma.sessionVaultEntry
    .update({
      where: { id: entry.id },
      data: { lastUsedAt: now },
    })
    .catch(() => {});
  return parsed;
}

export async function revokeVaultForSite(
  site: BrowserSiteId,
  now: Date = new Date(),
): Promise<{ revokedCount: number }> {
  const prisma = getPrisma();
  const res = await prisma.sessionVaultEntry.updateMany({
    where: { site, revokedAt: null },
    data: { revokedAt: now },
  });
  await prisma.siteConnection.upsert({
    where: { tenantId_site: { tenantId: "default", site } },
    create: {
      site,
      loginState: "unconfigured",
      authMode: "none",
      expiresAt: null,
      lastError: null,
    },
    update: {
      loginState: "unconfigured",
      authMode: "none",
      expiresAt: null,
      lastError: null,
    },
  });
  return { revokedCount: res.count };
}

export async function sweepExpiredVaultEntries(
  now: Date = new Date(),
): Promise<{ expiredVaults: number; expiredConnections: number }> {
  const prisma = getPrisma();
  const vaults = await prisma.sessionVaultEntry.updateMany({
    where: { revokedAt: null, expiresAt: { lte: now } },
    data: { revokedAt: now },
  });
  const conns = await prisma.siteConnection.updateMany({
    where: {
      loginState: "verified",
      expiresAt: { not: null, lte: now },
    },
    data: {
      loginState: "expired",
      lastError: "Session expired after 24h vault TTL.",
    },
  });
  return {
    expiredVaults: vaults.count,
    expiredConnections: conns.count,
  };
}
