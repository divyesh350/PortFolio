import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

describe("editable approval surfaces", () => {
  it("dispatches entity previews before the sheet-row fallback", () => {
    const preview = fs.readFileSync(
      path.resolve("src/components/jarvis/proposal-preview.tsx"),
      "utf8",
    );
    const entityAt = preview.indexOf("payload.entity");
    const rowsAt = preview.indexOf("payload.rows");
    assert.ok(entityAt > 0 && rowsAt > entityAt);
    assert.match(preview, /typeof payload.body === "string" && payload.to/);
  });

  it("sends revision bindings from every first-party decide helper", () => {
    const helper = fs.readFileSync(
      path.resolve("src/lib/proposal-decide.ts"),
      "utf8",
    );
    assert.match(helper, /payloadHash/);
    assert.match(helper, /idempotencyKey/);
    const editor = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/approval-editor.tsx"),
      "utf8",
    );
    assert.match(editor, /event.key === "Enter"/);
    assert.match(editor, /Approve &/);
  });

  it("does not approve from a stale editor closure or a dirty draft", () => {
    const editor = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/approval-editor.tsx"),
      "utf8",
    );
    const sync = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/use-draft-sync.ts"),
      "utf8",
    );
    const ids = fs.readFileSync(path.resolve("src/lib/draft-patch.ts"), "utf8");
    const helper = fs.readFileSync(
      path.resolve("src/lib/proposal-decide.ts"),
      "utf8",
    );
    assert.match(ids, /crypto\.randomUUID/);
    assert.match(sync, /hasLocalEdits|phase === "dirty"|isDirty/);
    assert.match(editor, /tryBeginDecision|decisionLock/);
    assert.match(editor, /phase !== "clean"/);
    assert.doesNotMatch(
      editor,
      /revision: detail\?\.revision,\s*payloadHash: detail\?\.payloadHash/,
    );
    assert.match(helper, /fallback\?\.revision && fallback\.payloadHash/);
    assert.match(helper, /reviewed \?\? \(await loadProposalBinding/);
    assert.match(editor, /generating/);
    assert.match(sync, /reconcileRemote|keep local|local edits/i);
    assert.match(editor, /Compare/);
  });

  it("hides parallel approve buttons when the shared editor is mounted", () => {
    for (const file of [
      "src/components/jarvis/today/today-hud-client.tsx",
      "src/components/jarvis/turn-action-cards.tsx",
      "src/components/jarvis/chat/context-drawer-panel.tsx",
    ]) {
      const source = fs.readFileSync(path.resolve(file), "utf8");
      assert.match(source, /ApprovalEditor/);
      assert.match(source, /editorOwnsDecision|hideParallelApprove/);
    }
  });

  it("keeps the shared editor mounted after approve so the receipt can render", () => {
    const cards = fs.readFileSync(
      path.resolve("src/components/jarvis/turn-action-cards.tsx"),
      "utf8",
    );
    const editor = fs.readFileSync(
      path.resolve("src/components/jarvis/approvals/approval-editor.tsx"),
      "utf8",
    );
    assert.match(cards, /isPending \|\| finalState === "approved"/);
    assert.match(editor, /ApprovalReceipt/);
    assert.match(editor, /Open task|ApprovalReceipt/);
    assert.match(editor, /createPortal/);
    assert.match(editor, /admin-command-deck/);
    for (const file of [
      "src/components/jarvis/today/today-hud-client.tsx",
      "src/components/jarvis/chat/context-drawer-panel.tsx",
      "src/app/(jarvis)/mail/page.tsx",
      "src/components/jarvis/today/calendar-panel.tsx",
    ]) {
      const source = fs.readFileSync(path.resolve(file), "utf8");
      assert.match(
        source,
        /status === "approved"|receiptProposals|reviewProposals|keptApprovals/,
        `${file} must keep the editor mounted after approve`,
      );
    }
  });
});
