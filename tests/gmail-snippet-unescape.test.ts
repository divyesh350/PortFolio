import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { unescapeHtml } from "../src/lib/html-unescape";

describe("gmail snippet unescape", () => {
  it("turns stored entities back into readable text", () => {
    assert.equal(
      unescapeHtml("Tom &amp; Jerry said &quot;hello&quot;"),
      'Tom & Jerry said "hello"',
    );
  });
});
