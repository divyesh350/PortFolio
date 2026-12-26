import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reverseDraftPatch } from "../src/lib/draft-patch";

describe("draft reverse patch", () => {
  it("clears a newly added due date and restores zero and false", () => {
    const previous = {
      title: "Jarvis Test",
      estimatedMinutes: 30,
      completed: false,
    };
    const current = {
      title: "Jarvis Test",
      estimatedMinutes: 0,
      completed: true,
      dueDate: "2026-12-27T12:30:00Z",
      description: null,
    };
    const reverse = reverseDraftPatch(current, previous);
    assert.equal(reverse.set.estimatedMinutes, 30);
    assert.equal(reverse.set.completed, false);
    assert.ok(reverse.clear.includes("dueDate"));
    assert.ok(reverse.clear.includes("description"));
  });
});
