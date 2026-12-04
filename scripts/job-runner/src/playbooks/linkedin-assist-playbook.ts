/**
 * @file linkedin-assist-playbook.ts
 * @description Opens a LinkedIn job and the drafted answers. Never clicks Apply
 *              or Submit. Submitted is recorded only when the person confirms.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import type { BrowserHandle } from "../providers/types.js";
import { fillKnownAnswers, pageGate } from "./page-actions.js";
import type { ApplyAssignment, PlaybookHooks } from "./types.js";

export async function runLinkedInAssistPlaybook(
  handle: BrowserHandle,
  assignment: ApplyAssignment,
  hooks: PlaybookHooks,
): Promise<void> {
  await handle.page.goto(assignment.sourceUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  const gate = await pageGate(handle.page);
  if (gate) {
    const live = await handle.mintLiveUrl({
      interactable: true,
      timeoutMs: 600000,
      instructions: "Sign in, then press Done. JARVIS will not click Apply.",
    });
    await hooks.report({
      status: "needs_human",
      errorKind: "login_required",
      step: "LinkedIn needs you signed in.",
      liveURL: live?.liveURL,
    });
    await hooks.waitFor(["human_done", "stop"]);
    if (live) await handle.closeLiveUrl(live.liveURLId);
  }
  await fillKnownAnswers(handle.page, assignment.answers);
  const shot = await handle.screenshot();
  await hooks.report({
    status: "review",
    step: "Assist only. Apply and Submit are not clicked.",
    screenshotBase64: shot.toString("base64"),
    fieldSummary: { answers: assignment.answers },
  });
  const command = await hooks.waitFor(["assist_done", "stop"]);
  await hooks.report({
    status: command === "assist_done" ? "submitted" : "cancelled",
    step:
      command === "assist_done"
        ? "You confirmed the LinkedIn application."
        : "LinkedIn assist stopped.",
  });
}
