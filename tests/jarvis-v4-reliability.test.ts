import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  parseRupeeInputToPaise,
  toLocalInput,
} from "../src/components/jarvis/approvals/field-renderer";
import { classifyReadback } from "../src/components/jarvis/approvals/use-approval-readback";
import { mayApplySuggestion, reviewKeys } from "../src/lib/review-keys";

test("mayApplySuggestion rejects stale, dirty, or mismatched stamps", () => {
  const base = { id: "p-1", revision: 2, editSeq: 3 };
  assert.equal(mayApplySuggestion(base, base, false), true);
  assert.equal(mayApplySuggestion(base, base, true), false);
  assert.equal(mayApplySuggestion(base, { ...base, editSeq: 4 }, false), false);
  assert.equal(
    mayApplySuggestion(base, { ...base, revision: 3 }, false),
    false,
  );
  assert.equal(mayApplySuggestion(base, { ...base, id: "p-2" }, false), false);
});

test("toLocalInput renders UTC timestamp in account timezone (Asia/Kolkata)", () => {
  // 2026-12-27T12:30:00Z is 18:00 IST regardless of host/browser local timezone.
  assert.equal(
    toLocalInput("2026-12-27T12:30:00Z", true, "Asia/Kolkata"),
    "2026-12-27T18:00",
  );
  assert.equal(
    toLocalInput("2026-12-27T12:30:00Z", true, "UTC"),
    "2026-12-27T12:30",
  );
  assert.equal(toLocalInput("2026-12-27", false, "Asia/Kolkata"), "2026-12-27");
});

test("parseRupeeInputToPaise uses exact decimal conversion without float drift", () => {
  assert.equal(parseRupeeInputToPaise("19.99"), 1999);
  assert.equal(parseRupeeInputToPaise("0.01"), 1);
  assert.equal(parseRupeeInputToPaise("23300"), 2330000);
  assert.equal(parseRupeeInputToPaise("8000.5"), 800050);
  assert.equal(parseRupeeInputToPaise(""), "");
  // Invalid inputs stay uncoerced so server validation returns a field error.
  assert.equal(parseRupeeInputToPaise("12.345"), "12.345");
  assert.equal(parseRupeeInputToPaise("-5"), "-5");
});

test("reviewKeys builds scoped opaque cache keys", () => {
  assert.deepEqual(reviewKeys.draft("acct_1", "prop_9"), [
    "jarvis",
    "acct_1",
    "proposal",
    "prop_9",
  ]);
  assert.deepEqual(reviewKeys.record("acct_1", "task", "t_42"), [
    "jarvis",
    "acct_1",
    "record",
    "task",
    "t_42",
  ]);
});

test("useDraftSync increments editSeq on edit, clear, and undo", () => {
  const source = readFileSync(
    "src/components/jarvis/approvals/use-draft-sync.ts",
    "utf8",
  );
  const matches = source.match(/editSeq\.current \+= 1;/g) || [];
  assert.equal(matches.length, 3);
  assert.ok(source.includes("getStamp"));
});

test("ApprovalEditor scopes focus-approve events and disables uncertain approve", () => {
  const source = readFileSync(
    "src/components/jarvis/approvals/approval-editor.tsx",
    "utf8",
  );
  assert.ok(
    source.includes("if (targetId && targetId !== proposalId) return;"),
  );
  assert.ok(source.includes("mayApplySuggestion("));
  assert.ok(source.includes("!decision.uncertain"));
  assert.ok(source.includes("Check status"));
});

test("read-back requires an observed record and compares canonical values", () => {
  assert.equal(classifyReadback({ title: "Test" }, null).status, "unavailable");
  assert.equal(classifyReadback({}, { title: "Test" }).status, "unavailable");
  assert.equal(
    classifyReadback({ title: "Test" }, { title: "Test" }).status,
    "matched",
  );
  assert.equal(
    classifyReadback({ title: "Test" }, { title: "Other" }).status,
    "differences",
  );
  assert.equal(
    classifyReadback({ description: null }, {}).status,
    "differences",
  );
  assert.equal(
    classifyReadback(
      { dueDate: "2026-12-27T12:30:00Z" },
      { dueDate: "2026-12-27T18:00:00+05:30" },
    ).status,
    "matched",
  );
});
