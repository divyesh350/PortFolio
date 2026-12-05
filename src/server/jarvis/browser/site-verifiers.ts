/**
 * @file site-verifiers.ts
 * @description Portal login metadata, cookie domain filters, and Playwright DOM verification
 *              snippets across `ats`, `naukri`, `instahyre`, `hirist`, and `linkedin` (assist-only).
 *
 * @responsibilities
 * - Provide canonical `loginUrl`, `verifyUrl`, `cookieDomainFilters`, and Playwright login-state
 *   verification code used by `remote_exec` health checks and wizard verification.
 *
 * @dependencies
 * - ./constants: BrowserSiteId
 *
 * @usedBy
 * - src/server/jarvis/browser/session-vault-service.ts
 * - src/server/jarvis/browser/site-login-service.ts
 * - src/inngest/functions/browser-login-health.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { BrowserSiteId } from "./constants";

export interface SiteLoginDescriptor {
  site: BrowserSiteId;
  label: string;
  loginUrl: string;
  verifyUrl: string;
  cookieDomains: readonly string[];
  assistOnly: boolean;
  requiresIndianIpHint: boolean;
  verifyScript: string;
}

function makeGenericVerifierScript(
  verifyUrl: string,
  loggedInSelector: string,
  loginWallSelector: string,
): string {
  return `
const cookies = __COOKIES__;
if (Array.isArray(cookies) && cookies.length > 0) {
  await context.addCookies(cookies);
}
await page.goto(${JSON.stringify(verifyUrl)}, { waitUntil: "domcontentloaded", timeout: 22000 });
await page.waitForTimeout(1000);
const url = page.url();
const hasWall = (await page.locator(${JSON.stringify(loginWallSelector)}).count().catch(() => 0)) > 0;
const hasSession = (await page.locator(${JSON.stringify(loggedInSelector)}).count().catch(() => 0)) > 0;
const lowerUrl = url.toLowerCase();
const urlLooksLikeLogin = /login|signin|authwall|session-expired/.test(lowerUrl);
const authenticated = !urlLooksLikeLogin && (!hasWall || hasSession);
return { authenticated, url, hasWall, hasSession };
`;
}

export const SITE_LOGIN_DESCRIPTORS: Record<
  BrowserSiteId,
  SiteLoginDescriptor
> = {
  ats: {
    site: "ats",
    label: "Company Career Pages (ATS)",
    loginUrl: "https://example.com",
    verifyUrl: "https://example.com",
    cookieDomains: [],
    assistOnly: false,
    requiresIndianIpHint: false,
    verifyScript: `return { authenticated: true, url: page.url() };`,
  },
  naukri: {
    site: "naukri",
    label: "Naukri (naukri.com)",
    loginUrl: "https://www.naukri.com/nlogin/login",
    verifyUrl: "https://www.naukri.com/mnjuser/homepage",
    cookieDomains: ["naukri.com"],
    assistOnly: false,
    requiresIndianIpHint: true,
    verifyScript: makeGenericVerifierScript(
      "https://www.naukri.com/mnjuser/homepage",
      'a[href*="profile"], .user-name, [class*="nI-gNb-drawer"]',
      'input[type="password"], #usernameField, button:has-text("Login")',
    ),
  },
  instahyre: {
    site: "instahyre",
    label: "Instahyre (instahyre.com)",
    loginUrl: "https://www.instahyre.com/login/",
    verifyUrl: "https://www.instahyre.com/candidate/opportunities/",
    cookieDomains: ["instahyre.com"],
    assistOnly: false,
    requiresIndianIpHint: false,
    verifyScript: makeGenericVerifierScript(
      "https://www.instahyre.com/candidate/opportunities/",
      'a[href*="/candidate/profile"], [class*="opportunity-row"], [class*="candidate-nav"]',
      'input[name="password"], form[action*="login"], button:has-text("Login")',
    ),
  },
  hirist: {
    site: "hirist",
    label: "Hirist.tech (hirist.tech)",
    loginUrl: "https://www.hirist.tech/login",
    verifyUrl: "https://www.hirist.tech/my-hirist",
    cookieDomains: ["hirist.tech"],
    assistOnly: false,
    requiresIndianIpHint: false,
    verifyScript: makeGenericVerifierScript(
      "https://www.hirist.tech/my-hirist",
      'a[href*="profile"], [class*="profile-menu"], [class*="applied-jobs"]',
      'input[type="password"], button:has-text("Sign In"), button:has-text("Login")',
    ),
  },
  linkedin: {
    site: "linkedin",
    label: "LinkedIn (Assist-Only)",
    loginUrl: "https://www.linkedin.com/login",
    verifyUrl: "https://www.linkedin.com/feed/",
    cookieDomains: ["linkedin.com"],
    assistOnly: true,
    requiresIndianIpHint: false,
    verifyScript: makeGenericVerifierScript(
      "https://www.linkedin.com/feed/",
      '[data-test-id="feed-container"], nav .global-nav__me, .feed-identity-module',
      'form.login__form, input#password, [data-tracking-control-name*="auth_wall"]',
    ),
  },
};

export function getSiteLoginDescriptor(
  site: BrowserSiteId,
): SiteLoginDescriptor {
  return SITE_LOGIN_DESCRIPTORS[site];
}
