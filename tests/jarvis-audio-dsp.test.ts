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
});
