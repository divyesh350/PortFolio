/**
 * @file index.ts
 * @description Server-side Playwright JS snippet generators executed inside Kernel
 *              `remote_exec` steps for ATS, Naukri, Instahyre, Hirist.tech, and
 *              LinkedIn (strictly assist-only — never clicks Apply or Submit).
 *
 * @responsibilities
 * - Provide portal-specific form fill and login-wall detection scripts for `kernel-provider`.
 * - Enforce hard assist-only invariant for LinkedIn.
 *
 * @dependencies
 * - ../constants: BrowserSiteId
 *
 * @usedBy
 * - src/inngest/functions/browser-apply.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { BrowserSiteId } from "../constants";

export function buildPortalFillCode(input: {
  site: BrowserSiteId;
  sourceUrl: string;
  cookiesJson: string;
  answers?: Record<string, string>;
}): string {
  const safeUrl = JSON.stringify(input.sourceUrl);
  const safeSite = JSON.stringify(input.site);
  const safeAnswers = JSON.stringify(input.answers ?? {});

  const portalSpecificFill =
    input.site === "linkedin"
      ? `
// LinkedIn strict assist-only: never click Easy Apply or Submit
const assistReady = true;
`
      : input.site === "instahyre"
        ? `
const applyTrigger = page.locator('button:has-text("Apply"), a:has-text("Apply")').first();
const needsLogin = (await page.locator('input[name="password"], form[action*="login"]').count().catch(() => 0)) > 0;
`
        : input.site === "hirist"
          ? `
const needsLogin = (await page.locator('input[type="password"], button:has-text("Sign In")').count().catch(() => 0)) > 0;
`
          : input.site === "naukri"
            ? `
const needsLogin = (await page.locator('input[type="password"], #usernameField').count().catch(() => 0)) > 0;
`
            : `
const answers = ${safeAnswers};
for (const [k, v] of Object.entries(answers)) {
  if (!v) continue;
  const inputEl = page.locator(\`input[name*="\${k}" i], textarea[name*="\${k}" i]\`).first();
  if ((await inputEl.count().catch(() => 0)) > 0) {
    await inputEl.fill(String(v)).catch(() => {});
  }
}
`;

  return `
const cookies = ${input.cookiesJson};
if (Array.isArray(cookies) && cookies.length > 0) {
  await context.addCookies(cookies);
}
await page.goto(${safeUrl}, { waitUntil: "domcontentloaded", timeout: 22000 });
await page.waitForTimeout(1200);
${portalSpecificFill}
const title = await page.title().catch(() => "");
const shotBuf = await page.screenshot({ type: "jpeg", quality: 55 });
return { title, site: ${safeSite}, url: page.url(), screenshotBase64: shotBuf.toString("base64") };
`;
}

export function buildPortalSubmitCode(site: BrowserSiteId): string {
  if (site === "linkedin") {
    throw new Error(
      "LinkedIn assist-only policy forbids automated Submit clicks.",
    );
  }
  return `
const btn = page.locator('button[type="submit"], input[type="submit"], button:has-text("Submit"), button:has-text("Apply")').first();
if (await btn.count()) {
  await btn.click({ timeout: 8000 });
  await page.waitForTimeout(1500);
}
const shotBuf = await page.screenshot({ type: "jpeg", quality: 60 });
return { url: page.url(), screenshotBase64: shotBuf.toString("base64") };
`;
}
