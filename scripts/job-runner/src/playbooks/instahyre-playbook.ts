/**
 * @file instahyre-playbook.ts
 * @description Instahyre portal apply playbook with interactive login handoff.
 *              Saves session profile only after verifying login wall cleared.
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { BrowserHandle } from "../providers/types.js";
import { runAtsPlaybook } from "./ats-playbook.js";
import { pageGate } from "./page-actions.js";
import type { ApplyAssignment, PlaybookHooks } from "./types.js";

export async function runInstahyrePlaybook(
  handle: BrowserHandle,
  assignment: ApplyAssignment,
  hooks: PlaybookHooks,
): Promise<void> {
  await handle.page.goto(assignment.sourceUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  if ((await pageGate(handle.page)) === "login") {
    const live = await handle.mintLiveUrl({
      interactable: true,
      timeoutMs: 600000,
      instructions: "Log in to Instahyre, then press Done.",
    });
    await hooks.report({
      status: "logging_in",
      errorKind: "login_required",
      step: "Instahyre login handed to you.",
      liveURL: live?.liveURL,
    });
    const command = await hooks.waitFor(["human_done", "stop"]);
    if (live) await handle.closeLiveUrl(live.liveURLId);
    if (command !== "human_done" || (await pageGate(handle.page)) !== null) {
      await hooks.report({
        status: "needs_human",
        errorKind: "login_required",
        step: "Instahyre login is not finished. Profile was not saved.",
      });
      return;
    }
    if (hooks.profileName) await handle.saveProfile(hooks.profileName);
  }
  await runAtsPlaybook(handle, assignment, hooks);
}
