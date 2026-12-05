/**
 * @file login-health-service.ts
 * @description Daily login-health & 24h Session Vault sweeper. Reaps expired vault
 *              entries, verifies active portal sessions, updates `SiteConnection`
 *              rows, and dispatches sanitized Telegram alerts when sessions expire.
 *              Strictly guards Telegram messages via `assertTextHasNoLiveUrl`.
 *
 * @responsibilities
 * - Run `sweepExpiredVaultEntries()` to mark expired vaults/connections cleanly.
 * - Headlessly re-verify active non-ATS portal sessions (`testSiteConnection`).
 * - Send sanitized Telegram alert listing expired sites and linking `/admin/settings/browser-logins`.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../provider-secret-service: resolveTelegramSecret
 * - ../telegram-service: sendTelegramMessage
 * - ./constants: BrowserSiteId
 * - ./live-url: assertTextHasNoLiveUrl
 * - ./session-vault-service: sweepExpiredVaultEntries
 * - ./site-login-service: testSiteConnection
 *
 * @usedBy
 * - src/inngest/functions/browser-login-health.ts
 * - tests/jarvis-v10-session-vault.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getPrisma } from "@/server/db/prisma";
import { resolveTelegramSecret } from "../provider-secret-service";
import { sendTelegramMessage } from "../telegram-service";
import type { BrowserSiteId } from "./constants";
import { assertTextHasNoLiveUrl } from "./live-url";
import { sweepExpiredVaultEntries } from "./session-vault-service";
import { testSiteConnection } from "./site-login-service";

export interface LoginHealthSweepResult {
  expiredVaults: number;
  expiredConnections: number;
  checkedSites: string[];
  expiredSites: string[];
  alertSent: boolean;
}

/**
 * Builds a strictly sanitized Telegram expiry notice (verified via `assertTextHasNoLiveUrl`).
 */
export function buildSanitizedLoginExpiryNotice(
  expiredSites: readonly string[],
): string {
  const unique = Array.from(new Set(expiredSites.filter(Boolean)));
  const msg = `Browser portal login alert: ${unique.join(", ")} ${unique.length === 1 ? "session needs" : "sessions need"} reconnection. Open Settings -> Browser Logins in admin to renew cleanly.`;
  assertTextHasNoLiveUrl(msg);
  return msg;
}

export async function runBrowserLoginHealthSweep(options?: {
  now?: Date;
  skipRemoteCheck?: boolean;
}): Promise<LoginHealthSweepResult> {
  const now = options?.now ?? new Date();
  const sweep = await sweepExpiredVaultEntries(now).catch(() => ({
    expiredVaults: 0,
    expiredConnections: 0,
  }));

  const prisma = getPrisma();
  const activeConns = await prisma.siteConnection
    .findMany({
      where: {
        site: { not: "ats" },
        loginState: { in: ["verified", "expired"] },
      },
    })
    .catch(() => []);

  const checkedSites: string[] = [];
  const expiredSites: string[] = [];

  for (const conn of activeConns) {
    if (conn.loginState === "expired") {
      expiredSites.push(conn.site);
      continue;
    }
    if (options?.skipRemoteCheck) {
      checkedSites.push(conn.site);
      continue;
    }
    const res = await testSiteConnection(conn.site as BrowserSiteId).catch(
      () => ({ ok: false, loginState: "expired" }),
    );
    checkedSites.push(conn.site);
    if (!res.ok || res.loginState !== "verified") {
      expiredSites.push(conn.site);
    }
  }

  let alertSent = false;
  if (expiredSites.length > 0) {
    try {
      const chatId = await resolveTelegramSecret("telegram_chat");
      if (chatId) {
        const notice = buildSanitizedLoginExpiryNotice(expiredSites);
        await sendTelegramMessage(chatId, notice);
        alertSent = true;
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    expiredVaults: sweep.expiredVaults,
    expiredConnections: sweep.expiredConnections,
    checkedSites,
    expiredSites,
    alertSent,
  };
}
