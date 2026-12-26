import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseLifeOsSearch } from "../src/lib/life-os-deep-link";
import {
  isLooksGoodCommand,
  shouldApplyVoiceTranscript,
} from "../src/hooks/voice/voice-draft-commands";

describe("approval field renderer and destination parity", () => {
  it("maps typed controls and keeps unknown fields read-only", () => {
    const renderer = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/field-renderer.tsx"),
      "utf8",
    );
    assert.match(renderer, /datetime-local/);
    assert.match(renderer, /type === "minutes"/);
    assert.match(renderer, /type === "money"/);
    assert.match(renderer, /from "cmdk"/);
    assert.match(renderer, /WEEKDAYS/);
    assert.match(renderer, /Unmapped field/);
    assert.match(renderer, /KNOWN_TYPES/);
  });

  it("reads Life OS tab and saved id from the query string", () => {
    assert.deepEqual(parseLifeOsSearch("?tab=tasks&id=task-1"), {
      tab: "tasks",
      id: "task-1",
    });
    assert.deepEqual(parseLifeOsSearch("tab=finance"), {
      tab: "finance",
      id: null,
    });
    const lifeData = fs.readFileSync(
      path.resolve("src/components/jarvis/life-os/use-life-data.ts"),
      "utf8",
    );
    assert.match(lifeData, /useSearchParams/);
    assert.match(lifeData, /focusedRecordId/);
  });

  it("applies only final voice transcripts and never approves from speech", () => {
    assert.equal(shouldApplyVoiceTranscript(false), false);
    assert.equal(shouldApplyVoiceTranscript(true), true);
    assert.equal(isLooksGoodCommand("Looks good"), true);
    assert.equal(isLooksGoodCommand("approve it"), false);
    const editor = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/approval-editor.tsx"),
      "utf8",
    );
    assert.match(editor, /jarvis:focus-approve/);
    assert.match(editor, /Saved with differences|ApprovalReceipt/);
  });

  it("uses the shared editor on mail, calendar, and browser review", () => {
    for (const file of [
      "src/app/(jarvis)/mail/page.tsx",
      "src/components/jarvis/today/calendar-panel.tsx",
      "src/components/jarvis/browser/viewport-panel.tsx",
    ]) {
      const source = fs.readFileSync(path.resolve(file), "utf8");
      assert.match(source, /ApprovalEditor/);
    }
  });
});
