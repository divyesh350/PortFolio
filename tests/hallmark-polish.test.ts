/**
 * Hallmark remaining polish: named progress transitions, login first paint,
 * glued arrows, play glyphs, 100vw, unlock copy, :active, and video poster.
 * HUD uppercase and command-deck tokens stay as recorded product choices.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("Hallmark remaining polish", () => {
  it("keeps Today honesty: error state and Memory as a count", () => {
    const overview = read("src/components/jarvis/today/overview-panel.tsx");
    assert.match(overview, /todayError/);
    assert.match(overview, /facts/);
    assert.doesNotMatch(overview, /memCount\/100/);
    assert.match(overview, /transition-\[width\]/);
  });

  it("progress fills use named width transitions", () => {
    const files = [
      "src/components/ui/progress-line.tsx",
      "src/components/jarvis/media-player-bar.tsx",
      "src/components/jarvis/chat/import-dialog.tsx",
      "src/components/jarvis/brain/filters-panel.tsx",
      "src/components/jarvis/today/overview-panel.tsx",
    ];
    for (const file of files) {
      const source = read(file);
      assert.match(source, /transition-\[width\]/, file);
      assert.doesNotMatch(
        source,
        /h-full[^"\n]*transition-all|transition-all[^"\n]*h-full/,
        file,
      );
    }
  });

  it("login first paint matches the sign-in shell and reads error on the server", () => {
    const page = read("src/components/auth/owner-login-page.tsx");
    const login = read("src/components/auth/owner-login.tsx");
    const jarvisLogin = read("src/app/(jarvis)/login/page.tsx");
    const adminLogin = read("src/app/admin/login/page.tsx");
    assert.doesNotMatch(page, /Loading JARVIS/);
    assert.doesNotMatch(page, /tracking-label uppercase/);
    assert.match(page, /Sign in to JARVIS|sign-in shell|Preparing sign-in/);
    assert.doesNotMatch(login, /useSearchParams/);
    assert.match(login, /Object\.hasOwn\(ERROR_MESSAGES/);
    assert.match(jarvisLogin, /searchParams/);
    assert.match(adminLogin, /searchParams/);
  });

  it("JARVIS links drop glued arrows and play glyphs", () => {
    const mail = read("src/app/(jarvis)/mail/page.tsx");
    const skills = read("src/app/(jarvis)/skills/page.tsx");
    const inbox = read("src/components/jarvis/agent-inbox.tsx");
    const activity = read("src/components/jarvis/today/activity-panel.tsx");
    const tools = read("src/components/jarvis/today/connected-tools-panel.tsx");
    const brain = read("src/components/jarvis/brain/details-panel.tsx");
    const workspace = read("src/components/jarvis/today/workspace.tsx");
    assert.doesNotMatch(mail, /Next page →/);
    assert.doesNotMatch(mail, /← Today/);
    assert.match(mail, /Next page/);
    assert.match(mail, /ArrowLeft/);
    assert.doesNotMatch(skills, /Neural Core →/);
    assert.doesNotMatch(inbox, /artifacts →/);
    assert.doesNotMatch(inbox, /dock →/);
    assert.doesNotMatch(inbox, /Close ↓|Open ↑/);
    assert.doesNotMatch(activity, /▶/);
    assert.match(activity, /Play/);
    assert.doesNotMatch(tools, /▶/);
    assert.doesNotMatch(brain, /Open →/);
    assert.doesNotMatch(workspace, /Life OS ↗|Open ↗/);
  });

  it("replaces 100vw and unlock copy on JARVIS surfaces", () => {
    const command = read("src/components/jarvis/today/command.css");
    const media = read("src/components/jarvis/media-player-bar.tsx");
    const drawer = read("src/components/jarvis/chat/context-drawer-panel.tsx");
    const secrets = read("src/components/jarvis/settings/secrets-panel.tsx");
    const login = read("src/components/auth/owner-login.tsx");
    assert.doesNotMatch(command, /100vw|100dvw/);
    assert.doesNotMatch(media, /100vw|100dvw/);
    assert.doesNotMatch(drawer, /100vw|100dvw/);
    assert.match(command, /100%/);
    assert.doesNotMatch(secrets, /unlock/i);
    assert.doesNotMatch(media, /unlock browser audio/i);
    assert.doesNotMatch(login, /unlocks both/);
  });

  it("adds pressed states and a live-browser video poster", () => {
    const button = read("src/components/ui/button.tsx");
    const mail = read("src/app/(jarvis)/mail/page.tsx");
    const browser = read("src/app/(jarvis)/browser/page.tsx");
    const live = read("src/components/jarvis/live-browser.tsx");
    assert.match(button, /active:/);
    assert.match(mail, /active:/);
    assert.match(browser, /active:/);
    assert.match(live, /poster=/);
  });
});
