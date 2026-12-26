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
});
