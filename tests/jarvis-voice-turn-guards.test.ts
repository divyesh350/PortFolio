import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isLiveCallSpeechDurationSufficient,
  isMicCaptureUploadAllowed,
  MIN_LIVE_CALL_SPEECH_MS,
} from "@/server/jarvis/voice-turn-guards";

describe("isLiveCallSpeechDurationSufficient", () => {
  it("allows missing speechMs (Telegram and other channels)", () => {
    assert.equal(isLiveCallSpeechDurationSufficient(undefined), true);
  });

  it("rejects sub-minimum client-reported speech", () => {
    assert.equal(
      isLiveCallSpeechDurationSufficient(MIN_LIVE_CALL_SPEECH_MS - 1),
      false,
    );
    assert.equal(isLiveCallSpeechDurationSufficient(50), false);
    assert.equal(isLiveCallSpeechDurationSufficient(0), false);
  });

  it("accepts sustained speech at the minimum threshold", () => {
    assert.equal(
      isLiveCallSpeechDurationSufficient(MIN_LIVE_CALL_SPEECH_MS),
      true,
    );
    assert.equal(
      isLiveCallSpeechDurationSufficient(MIN_LIVE_CALL_SPEECH_MS + 200),
      true,
    );
  });

  it("bypasses duration check when the user manually sends the clip", () => {
    assert.equal(
      isLiveCallSpeechDurationSufficient(12, { manualSend: true }),
      true,
    );
  });

  it("rejects invalid numeric speechMs", () => {
    assert.equal(isLiveCallSpeechDurationSufficient(Number.NaN), false);
    assert.equal(isLiveCallSpeechDurationSufficient(-1), false);
  });
});

describe("isMicCaptureUploadAllowed", () => {
  it("blocks superseded or uncommitted recordings", () => {
    assert.equal(isMicCaptureUploadAllowed(1, 2, true), false);
    assert.equal(isMicCaptureUploadAllowed(2, 2, false), false);
  });

  it("allows upload when epoch matches and commit was intentional", () => {
    assert.equal(isMicCaptureUploadAllowed(3, 3, true), true);
  });
});
