import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { visibleMarkdown } from "../src/components/jarvis/shared/jarvis-markdown";

describe("JARVIS markdown tool JSON guard", () => {
  it("hides propose_crud calendar JSON dumps", () => {
    const dumped = `propose_crud
\`\`\`json
{
  "type": "calendar_event",
  "action": "delete",
  "filter": { "exclude_title_contains": ["ProInfra Sunrise Dailies"] }
}
\`\`\``;
    const visible = visibleMarkdown(dumped);
    assert.match(visible, /clearer change request/i);
    assert.equal(visible.includes("calendar_event"), false);
  });

  it("leaves ordinary replies unchanged", () => {
    assert.equal(
      visibleMarkdown("Queued 1 calendar delete proposal."),
      "Queued 1 calendar delete proposal.",
    );
  });
});
