import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("Decision Intelligence settings panel", () => {
  it("stays on monochrome cd-* tokens", () => {
    const src = readFileSync(
      "src/components/jarvis/settings/decision-intelligence-panel.tsx",
      "utf8",
    );
    assert.doesNotMatch(src, /\b(amber|yellow|gold)-/i);
    assert.match(src, /border-cd-line/);
    assert.match(src, /text-cd-muted/);
  });
});
