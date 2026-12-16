import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SpeechRecognitionRestartState,
  captionErrorMessage,
  recognitionRestartDelayMs,
  shouldScheduleRecognitionRestart,
} from "../src/lib/speech-captions";

describe("speech-captions", () => {
  it("captionErrorMessage maps network and not-allowed", () => {
    assert.equal(captionErrorMessage("network"), "network");
    assert.equal(captionErrorMessage("not-allowed"), "not-allowed");
    assert.equal(captionErrorMessage("no-speech"), null);
  });

  it("shouldScheduleRecognitionRestart respects intentional stop and not-allowed", () => {
    assert.equal(
      shouldScheduleRecognitionRestart({
        intentionalStop: true,
        listeningActive: true,
        lastError: null,
      }),
      false,
    );
    assert.equal(
      shouldScheduleRecognitionRestart({
        intentionalStop: false,
        listeningActive: true,
        lastError: "not-allowed",
      }),
      false,
    );
    assert.equal(
      shouldScheduleRecognitionRestart({
        intentionalStop: false,
        listeningActive: true,
        lastError: "network",
      }),
      true,
    );
  });

  it("SpeechRecognitionRestartState onError reports network and onEnd restarts after backoff", () => {
    const state = new SpeechRecognitionRestartState();
    state.prepareStart();
    const err = state.onError("network");
    assert.equal(err, "network");

    const first = state.onEnd(true);
    assert.equal(first.shouldRestart, true);
    assert.equal(first.delayMs, recognitionRestartDelayMs(0));

    state.markIntentionalStop();
    const stopped = state.onEnd(true);
    assert.equal(stopped.shouldRestart, false);
  });
});
