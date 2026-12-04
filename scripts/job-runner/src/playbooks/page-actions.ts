/**
 * @file page-actions.ts
 * @description Shared form filling. Unknown required questions are reported, not invented.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import type { Page } from "playwright-core";
import { detectHumanGate } from "../human-gate.js";

export async function pageGate(page: Page) {
  const bodyText = await page
    .locator("body")
    .innerText({ timeout: 2000 })
    .catch(() => "");
  return detectHumanGate({
    url: page.url(),
    bodyText: bodyText.slice(0, 2500),
    frameUrls: page.frames().map((frame) => frame.url()),
  });
}

export async function fillKnownAnswers(
  page: Page,
  answers: Record<string, string>,
): Promise<void> {
  for (const [label, value] of Object.entries(answers)) {
    if (!value.trim()) continue;
    const field = page.getByLabel(new RegExp(escapeRegExp(label), "i")).first();
    if ((await field.count()) === 0) continue;
    await field.fill(value).catch(() => undefined);
  }
}

export async function attachResume(
  page: Page,
  resumePath: string | null,
): Promise<void> {
  if (!resumePath) return;
  const input = page.locator('input[type="file"]').first();
  if ((await input.count()) === 0) return;
  await input.setInputFiles(resumePath).catch(() => undefined);
}

export async function clickSubmit(page: Page): Promise<boolean> {
  const button = page
    .getByRole("button", { name: /submit|send application/i })
    .first();
  if ((await button.count()) === 0) return false;
  await button.click();
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
