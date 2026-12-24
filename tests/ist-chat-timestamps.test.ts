import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatIstTime } from "../src/lib/ist-format";

describe("chat timestamps", () => {
  it("formats the same ISO instant identically for sidebar and transcript", () => {
    const instant = "2026-12-24T04:30:00.000Z";
    assert.equal(formatIstTime(instant), "10:00 AM");
    assert.equal(formatIstTime(instant), formatIstTime(new Date(instant)));
  });
});
