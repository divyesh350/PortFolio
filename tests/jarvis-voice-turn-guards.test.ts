import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAsrAlternativesHint,
  evaluateWebSpeechTranscript,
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

describe("evaluateWebSpeechTranscript", () => {
  it("accepts non-mutation transcripts >= 2 chars with confidence >= 0.80", () => {
    const res = evaluateWebSpeechTranscript({
      transcript: "  Good morning jarvis how are my habits  ",
      confidence: 0.82,
      alternatives: ["Good morning jarvis how are my habits"],
      speechSupported: true,
    });
    assert.equal(res.useFastPath, true);
    assert.equal(res.reason, "fast_path");
    assert.equal(
      res.normalizedTranscript,
      "Good morning jarvis how are my habits",
    );
  });

  it("treats Chrome confidence === 0 and < 0.80 as uncertain (Whisper rescue)", () => {
    const zeroConf = evaluateWebSpeechTranscript({
      transcript: "status check",
      confidence: 0,
      speechSupported: true,
    });
    assert.equal(zeroConf.useFastPath, false);
    assert.equal(zeroConf.reason, "uncertain_zero_confidence");

    const lowConf = evaluateWebSpeechTranscript({
      transcript: "status check",
      confidence: 0.79,
      speechSupported: true,
    });
    assert.equal(lowConf.useFastPath, false);
    assert.equal(lowConf.reason, "low_confidence");
  });

  it("requires confidence >= 0.88 for high-stakes money/number/mutation phrases", () => {
    const borderLow = evaluateWebSpeechTranscript({
      transcript: "log 5000 rupees loan payment",
      confidence: 0.85,
      speechSupported: true,
    });
    assert.equal(borderLow.useFastPath, false);
    assert.equal(borderLow.reason, "high_stakes_low_confidence");

    const highConf = evaluateWebSpeechTranscript({
      transcript: "log 5000 rupees loan payment",
      confidence: 0.9,
      speechSupported: true,
    });
    assert.equal(highConf.useFastPath, true);
    assert.equal(highConf.reason, "fast_path");
  });

  it("rejects unsupported browsers, STT errors, tiny clips, and letter fragments", () => {
    assert.equal(
      evaluateWebSpeechTranscript({
        transcript: "good morning",
        confidence: 0.95,
        speechSupported: false,
      }).reason,
      "unsupported",
    );
    assert.equal(
      evaluateWebSpeechTranscript({
        transcript: "good morning",
        confidence: 0.95,
        hadSpeechError: true,
      }).reason,
      "speech_error",
    );
    assert.equal(
      evaluateWebSpeechTranscript({
        transcript: "a",
        confidence: 0.95,
      }).reason,
      "empty_or_short",
    );
    assert.equal(
      evaluateWebSpeechTranscript({
        transcript: "s t p",
        confidence: 0.95,
      }).reason,
      "repeated_letter_fragments",
    );
  });
});

describe("buildAsrAlternativesHint", () => {
  it("omits hint when alternatives <= 1 or confidence >= 0.90", () => {
    assert.equal(
      buildAsrAlternativesHint("loan status", ["loan status"], 0.85),
      undefined,
    );
    assert.equal(
      buildAsrAlternativesHint(
        "loan status",
        ["loan status", "load status"],
        0.9,
      ),
      undefined,
    );
  });

  it("formats compact phonetic hint when alternatives > 1 and confidence < 0.90", () => {
    assert.equal(
      buildAsrAlternativesHint(
        "load amount",
        ["load amount", "loan amount"],
        0.84,
      ),
      '[ASR alternatives: "load amount" | "loan amount"]',
    );
  });
});
