/**
 * @file chat-dependable.test.ts
 * @description Deterministic unit tests for JARVIS dependable chat helpers: Unicode length
 *              parity, UTF-8 byte counting, section chunking/dedup, stream isolation,
 *              draft preservation, optimistic reconciliation, transcript windowing, and
 *              user-safe error sanitization.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  countCodePoints,
  isLongPaste,
  LONG_PASTE_CHARS,
  MAX_TURN_CHARS,
  mergeDraftOnFailure,
  reconcilePersistedMessages,
  sanitizeErrorMessage,
  splitIntoPreviewSections,
  utf8ByteLength,
  windowMessages,
} from "../src/components/jarvis/chat/chat-limits";
import {
  applyTokenFrame,
  type TokenFrame,
} from "../src/hooks/use-jarvis-live-stream";

test("countCodePoints matches Python Unicode scalar length including emoji and Indic text", () => {
  assert.equal(countCodePoints(""), 0);
  assert.equal(countCodePoints("hello"), 5);
  // Each surrogate-pair emoji counts as 1 codepoint (not JS UTF-16 length 2).
  assert.equal("😀".length, 2);
  assert.equal(countCodePoints("😀"), 1);
  assert.equal(countCodePoints("₹40,000 😀 ગુજરાતી"), 17);
});

test("utf8ByteLength counts multibyte currency, Gujarati, and emoji accurately", () => {
  assert.equal(utf8ByteLength("abc"), 3);
  assert.equal(utf8ByteLength("₹"), 3);
  assert.equal(utf8ByteLength("ગ"), 3);
  assert.equal(utf8ByteLength("😀"), 4);
  assert.equal(utf8ByteLength("₹😀"), 7);
});

test("isLongPaste flags long text or many lines cleanly", () => {
  assert.equal(isLongPaste("short note"), false);
  assert.equal(isLongPaste("a".repeat(LONG_PASTE_CHARS - 1)), false);
  assert.equal(isLongPaste("a".repeat(LONG_PASTE_CHARS)), true);
  assert.equal(isLongPaste("1\n2\n3\n4\n5\n6\n7"), false);
  assert.equal(isLongPaste("1\n2\n3\n4\n5\n6\n7\n8"), true);
});

test("splitIntoPreviewSections preserves final paragraph, detects duplicates, and flags overflow", () => {
  const repeated = "This is a repeated paragraph about focus goals.";
  const doc = [
    "# Section",
    repeated,
    "# Section",
    repeated,
    "# Final Section",
    "FINAL_FACT_SENTINEL: Always verify backups on Sunday.",
  ].join("\n\n");

  const sections = splitIntoPreviewSections(doc, 70, 2);
  assert.ok(sections.length >= 3);
  assert.ok(
    sections.some((s) => s.duplicate),
    "expected duplicate section to be detected",
  );
  assert.equal(sections[sections.length - 1]?.overLimit, true);
  assert.ok(
    sections
      .map((s) => s.content)
      .join("\n\n")
      .includes("FINAL_FACT_SENTINEL: Always verify backups on Sunday."),
  );
});

test("applyTokenFrame isolates streams by session+run, deduplicates indices, and replaces non-streamed text atomically", () => {
  const seen = new Map<string, Set<number>>();
  let state: Record<string, string> = {};

  const s1f0: TokenFrame = {
    kind: "token",
    runId: "run-1",
    sessionId: "sess-a",
    delta: "Hello ",
    index: 0,
    streamed: true,
  };
  const s2f0: TokenFrame = {
    kind: "token",
    runId: "run-2",
    sessionId: "sess-b",
    delta: "Separate ",
    index: 0,
    streamed: true,
  };

  state = applyTokenFrame(state, seen, s1f0);
  // Duplicate index must be ignored.
  state = applyTokenFrame(state, seen, s1f0);
  state = applyTokenFrame(state, seen, s2f0);
  state = applyTokenFrame(state, seen, {
    ...s1f0,
    delta: "world",
    index: 1,
    isFinal: true,
  });

  assert.equal(state["sess-a::run-1"], "Hello world");
  assert.equal(state["sess-b::run-2"], "Separate ");
  assert.equal(state["run-1"], "Hello world");
  assert.equal(state["run-2"], "Separate ");

  // Non-streamed final frame replaces atomically without duplicating prior text.
  state = applyTokenFrame(state, seen, {
    kind: "token",
    runId: "run-1",
    sessionId: "sess-a",
    delta: "Final atomic reply",
    index: 2,
    isFinal: true,
    streamed: false,
  });
  assert.equal(state["sess-a::run-1"], "Final atomic reply");

  // Empty delta or missing runId is a no-op.
  assert.equal(
    applyTokenFrame(state, seen, {
      kind: "token",
      runId: "",
      delta: "ignored",
      index: 0,
    }),
    state,
  );
});

test("mergeDraftOnFailure restores draft only when composer is empty", () => {
  assert.equal(mergeDraftOnFailure("", "failed prompt"), "failed prompt");
  assert.equal(mergeDraftOnFailure("   ", "failed prompt"), "failed prompt");
  assert.equal(
    mergeDraftOnFailure("newer typing", "failed prompt"),
    "newer typing",
  );
});

test("reconcilePersistedMessages deduplicates by id and clientTurnId while keeping failed drafts", () => {
  const persisted = [
    { id: "m1", role: "user", clientTurnId: "t-1", content: "Saved" },
    { id: "m2", role: "assistant", clientTurnId: null, content: "Reply" },
  ];
  const localPending = [
    { id: "tmp-1", role: "user", clientTurnId: "t-1", content: "Saved" },
    { id: "m2", role: "assistant", clientTurnId: null, content: "Dup reply" },
    { id: "tmp-2", role: "user", clientTurnId: "t-2", content: "Failed draft" },
  ];
  const merged = reconcilePersistedMessages(persisted, localPending);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((m) => m.id),
    ["m1", "m2", "tmp-2"],
  );
});

test("windowMessages keeps 500-message transcript responsive with trailing window", () => {
  const all = Array.from({ length: 500 }, (_, i) => ({ id: `m-${i}` }));
  const { visible, hiddenCount } = windowMessages(all, 80);
  assert.equal(visible.length, 80);
  assert.equal(hiddenCount, 420);
  assert.equal(visible[0]?.id, "m-420");
  assert.equal(visible[79]?.id, "m-499");
});

test("sanitizeErrorMessage hides tracebacks/SQL and gives actionable messages", () => {
  assert.equal(
    sanitizeErrorMessage(500, {
      detail: "Traceback (most recent call last): SELECT * FROM users",
    }),
    "Could not complete this request. Please retry.",
  );
  assert.match(
    sanitizeErrorMessage(413, {}),
    new RegExp(`${MAX_TURN_CHARS.toLocaleString()}`),
  );
  assert.match(sanitizeErrorMessage(409, {}), /already being processed/i);
  assert.match(sanitizeErrorMessage(429, {}), /rate limit/i);
  assert.match(sanitizeErrorMessage(503, {}), /temporarily unavailable/i);
  assert.equal(
    sanitizeErrorMessage(400, { error: { message: "Title is required." } }),
    "Title is required.",
  );
});
