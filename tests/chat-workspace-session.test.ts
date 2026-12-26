import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { normalizeListeningState } from "../src/components/jarvis/chat/chat-listening";
import {
  abortInFlightHistory,
  nextSessionAfterDelete,
  restoreSessionAfterHardRefresh,
  sessionSwitchClearsLocalState,
  shouldApplyHistoryResponse,
} from "../src/components/jarvis/chat/chat-session-switch";

describe("chat workspace session boundaries", () => {
  it("aborts in-flight history when the session changes", () => {
    const first = abortInFlightHistory(null);
    const second = abortInFlightHistory(first);
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, false);
    assert.equal(shouldApplyHistoryResponse(first, second), false);
    assert.equal(shouldApplyHistoryResponse(second, second), true);

    const workspace = fs.readFileSync(
      path.resolve("src/components/jarvis/chat/use-chat-workspace.tsx"),
      "utf8",
    );
    const sessions = fs.readFileSync(
      path.resolve("src/components/jarvis/chat/use-chat-sessions.ts"),
      "utf8",
    );
    assert.match(sessions, /abortInFlightHistory/);
    assert.match(sessions, /selectSession/);
    assert.match(sessions, /loadMessages/);
    assert.match(workspace, /useChatSessions/);
    assert.match(workspace, /historyRequest\.current\?\.abort/);
  });

  it("restores the stored session after a hard refresh", () => {
    const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.equal(restoreSessionAfterHardRefresh(sessions, "b")?.id, "b");
    assert.equal(restoreSessionAfterHardRefresh(sessions, "missing")?.id, "a");
    assert.equal(restoreSessionAfterHardRefresh([], "a"), null);
  });

  it("clears drafts when switching sessions and picks the next session after delete", () => {
    assert.deepEqual(sessionSwitchClearsLocalState(), {
      messages: [],
      failedDraftsCleared: true,
      draftTurnId: null,
    });
    const after = nextSessionAfterDelete(
      [{ id: "keep" }, { id: "gone" }],
      "gone",
      "gone",
    );
    assert.equal(after.switched, true);
    assert.equal(after.nextActive?.id, "keep");
    const untouched = nextSessionAfterDelete(
      [{ id: "keep" }, { id: "gone" }],
      "gone",
      "keep",
    );
    assert.equal(untouched.switched, false);
    assert.equal(untouched.nextActive?.id, "keep");
  });

  it("normalizes listening state without inventing questions", () => {
    assert.equal(normalizeListeningState({ active: false }), null);
    const state = normalizeListeningState({
      active: true,
      pendingQuestions: [{ id: "q1", text: "Which draft?", createdAt: "" }],
    });
    assert.equal(state?.pendingCount, 1);
    assert.equal(state?.pendingQuestions[0]?.text, "Which draft?");
  });
});
