import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SmartPauseDetector } from "../src/lib/audio-dsp";

describe("SmartPauseDetector", () => {
  it("constructs without calling Date.now and commits after silence", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
      minSpeechMs: 100,
    });
    detector.reset(1000);
    let snap = detector.update(0.5, "", 1100);
    assert.equal(snap.phase, "listening");
    snap = detector.update(0.35, "hello", 1200);
    assert.equal(snap.hasSpoken, true);
    snap = detector.update(0.02, "hello.", 2000);
    assert.equal(snap.phase, "commit");
  });

  it("does not lock out speech when speaking during calibration or with light ambient hum", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 280,
      minSpeechMs: 160,
    });
    detector.reset(1000);
    // Loud speech starts immediately during calibration
    let snap = detector.update(0.45, "", 1050);
    assert.equal(snap.speakingActive, true);
    snap = detector.update(0.42, "check tasks", 1250);
    assert.equal(snap.hasSpoken, true);
    // Ambient room hum (~0.06) after user stops should NOT block commit
    snap = detector.update(0.06, "check tasks", 1500);
    assert.equal(snap.phase, "thinking_pause");
    snap = detector.update(0.06, "check tasks", 2200);
    assert.equal(snap.phase, "commit");

    // Next live-call turn uses resetTurn without re-calibration delay
    detector.resetTurn(2300);
    snap = detector.update(0.35, "", 2340);
    assert.equal(snap.speakingActive, true);
    snap = detector.update(0.35, "", 2390);
    assert.equal(snap.phase, "speaking");
    snap = detector.update(0.32, "open obsidian", 2550);
    assert.equal(snap.hasSpoken, true);
    snap = detector.update(0.02, "open obsidian", 3350);
    assert.equal(snap.phase, "commit");
  });

  it("ignores duplicate interim transcript callbacks so silence countdown still commits", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
    });
    detector.reset(1000);
    detector.markTranscriptActivity(1100, "hello jarvis");
    // Repeated identical interim string must not reset lastSpeechAt
    detector.markTranscriptActivity(1750, "hello jarvis");
    const snap = detector.update(0.02, "hello jarvis", 1900);
    assert.equal(snap.phase, "commit");
  });
});
