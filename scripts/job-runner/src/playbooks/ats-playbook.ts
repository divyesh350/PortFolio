/**
 * @file ats-playbook.ts
 * @description Career-page and ATS apply. Stops for a person on CAPTCHA, OTP, or
 *              login, and does not click Submit until the second approval arrives.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import type { BrowserHandle } from "../providers/types.js";
import { isHostAllowedForSession } from "../domain-guard.js";
import {
  attachResume,
  clickSubmit,
  fillKnownAnswers,
  pageGate,
} from "./page-actions.js";
import type { ApplyAssignment, PlaybookHooks } from "./types.js";

export async function runAtsPlaybook(
  handle: BrowserHandle,
  assignment: ApplyAssignment,
  hooks: PlaybookHooks,
): Promise<void> {
  const { page } = handle;
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    if (!isHostAllowedForSession(frame.url(), assignment.allowedHosts)) {
      void hooks.report({
        status: "failed",
        errorKind: "blocked",
        step: "Navigation left the allowed hosts.",
      });
    }
  });
  await page.goto(assignment.sourceUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  const gate = await pageGate(page);
  if (gate) {
    await handoff(handle, hooks, gate);
    if ((await pageGate(page)) !== null) {
      await hooks.report({
        status: "needs_human",
        errorKind: gate === "login" ? "login_required" : "blocked",
        step: "The page still needs a person after Done.",
      });
      return;
    }
  }
  if (assignment.unknownQuestions.length > 0) {
    await hooks.report({
      status: "needs_human",
      errorKind: "form_unknown",
      step: `Unanswered: ${assignment.unknownQuestions.join(", ")}`,
    });
    return;
  }
  await fillKnownAnswers(page, assignment.answers);
  await attachResume(page, hooks.resumePath);
  const shot = await handle.screenshot();
  await hooks.report({
    status: "review",
    step: "Ready for review. Submit stays locked.",
    screenshotBase64: shot.toString("base64"),
  });
  const command = await hooks.waitFor(["submit_approved", "stop"]);
  if (command !== "submit_approved") {
    await hooks.report({ status: "cancelled", step: "Stopped before submit." });
    return;
  }
  const clicked = await clickSubmit(page);
  const proof = await handle.screenshot();
  await hooks.report({
    status: clicked ? "submitted" : "failed",
    errorKind: clicked ? undefined : "site_changed",
    step: clicked
      ? "Submitted after approval."
      : "Submit control was not on the page.",
    screenshotBase64: proof.toString("base64"),
  });
}

async function handoff(
  handle: BrowserHandle,
  hooks: PlaybookHooks,
  gate: string,
): Promise<void> {
  const live = await handle.mintLiveUrl({
    interactable: true,
    timeoutMs: 600000,
    instructions: `Finish the ${gate} step, then press Done.`,
  });
  await hooks.report({
    status: "needs_human",
    errorKind: gate === "login" ? "login_required" : "blocked",
    step: `Paused for ${gate}.`,
    liveURL: live?.liveURL,
  });
  await hooks.waitFor(["human_done", "stop"]);
  if (live) await handle.closeLiveUrl(live.liveURLId);
  if (hooks.profileName) await handle.saveProfile(hooks.profileName);
}
