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

  it("commits on silence before the caption stability cap in quiet rooms", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
      minSpeechMs: 100,
      autoSendCapMs: 1600,
    });
    detector.reset(1000);
    detector.update(0.5, "", 1100);
    detector.update(0.35, "hello", 1200);
    const snap = detector.update(0.02, "hello.", 2000);
    assert.equal(snap.phase, "commit");
  });

  it("commits at cap when energy stays above sustain with a stable caption", () => {
    for (const energy of [0.05, 0.09, 0.12, 0.3]) {
      const detector = new SmartPauseDetector({
        baseSilenceMs: 700,
        calibrationMs: 0,
        minSpeechMs: 100,
        autoSendCapMs: 1600,
      });
      detector.reset(1000);
      detector.update(0.5, "", 1100);
      detector.update(0.35, "hello world", 1200);
      let snap = detector.update(energy, "hello world", 1300);
      assert.equal(snap.phase, "speaking");
      snap = detector.update(energy, "hello world", 2801);
      assert.equal(snap.phase, "commit", `energy ${energy}`);
    }
  });

  it("uses extended cap for trailing and or comma", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
      minSpeechMs: 100,
      autoSendCapMs: 1600,
      autoSendExtendedMs: 2400,
    });
    detector.reset(1000);
    detector.update(0.5, "", 1100);
    detector.update(0.35, "check tasks and", 1200);
    let snap = detector.update(0.09, "check tasks and", 2801);
    assert.notEqual(snap.phase, "commit");
    snap = detector.update(0.09, "check tasks and", 3601);
    assert.equal(snap.phase, "commit");
  });

  it("caps extended wait at the absolute ceiling", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      thinkingSilenceMs: 10000,
      calibrationMs: 0,
      minSpeechMs: 100,
      autoSendCapMs: 1600,
      autoSendExtendedMs: 5000,
      autoSendAbsoluteMs: 3000,
    });
    detector.reset(1000);
    detector.update(0.5, "", 1100);
    detector.update(0.35, "one thing and", 1200);
    const energy = 0.35;
    for (let t = 1240; t < 4200; t += 40) {
      detector.update(energy, "one thing and", t);
    }
    let snap = detector.update(energy, "one thing and", 4199);
    assert.notEqual(snap.phase, "commit");
    snap = detector.update(energy, "one thing and", 4201);
    assert.equal(snap.phase, "commit");
  });

  it("commits at maxUtteranceMs when there is no caption but energy stays high", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
      minSpeechMs: 100,
      maxUtteranceMs: 20000,
    });
    detector.reset(1000);
    detector.update(0.45, "", 1100);
    detector.update(0.45, "", 1250);
    for (let t = 1400; t <= 21000; t += 200) {
      detector.update(0.09, "", t);
    }
    const snap = detector.update(0.09, "", 21101);
    assert.equal(snap.phase, "commit");
  });

  it("commits on energy drop before maxUtterance when there is no caption", () => {
    const detector = new SmartPauseDetector({
      baseSilenceMs: 700,
      calibrationMs: 0,
      minSpeechMs: 100,
      maxUtteranceMs: 20000,
    });
    detector.reset(1000);
    detector.update(0.45, "", 1100);
    detector.update(0.45, "", 1250);
    detector.update(0.06, "", 1500);
    let snap = detector.update(0.06, "", 1800);
    assert.equal(snap.phase, "thinking_pause");
    snap = detector.update(0.06, "", 2400);
    assert.equal(snap.phase, "commit");
  });
});
