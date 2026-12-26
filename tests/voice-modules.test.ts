import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  bargeInEnergyThreshold,
  bargeInSustained,
} from "../src/hooks/voice/voice-barge-in";
import { liveVoiceWsUrl } from "../src/hooks/voice/voice-live-ws";
import { audioFilenameForBlob } from "../src/hooks/voice/voice-mic";
import {
  applyFinalVoiceTranscript,
  createTurnId,
  interruptPlayback,
  isStopSpeakingCommand,
  shouldDropIncompleteGeneration,
} from "../src/hooks/voice/voice-turn";
import {
  isLooksGoodCommand,
  shouldApplyVoiceTranscript,
} from "../src/hooks/voice/voice-draft-commands";

describe("voice module split", () => {
  it("applies only final transcripts and focuses Approve for looks-good", () => {
    assert.equal(shouldApplyVoiceTranscript(false), false);
    assert.deepEqual(applyFinalVoiceTranscript("change priority", false), {
      apply: false,
      focusApprove: false,
    });
    assert.deepEqual(applyFinalVoiceTranscript("Looks good", true), {
      apply: true,
      focusApprove: true,
    });
    assert.equal(isLooksGoodCommand("Looks good"), true);
    assert.equal(isLooksGoodCommand("approve it"), false);
    assert.equal(isStopSpeakingCommand("stop talking"), true);
  });

  it("drops incomplete generations on interrupt and never treats speech as approval", () => {
    assert.equal(shouldDropIncompleteGeneration(true, false), true);
    assert.equal(shouldDropIncompleteGeneration(false, true), true);
    assert.equal(shouldDropIncompleteGeneration(false, false), false);
    let stopped = false;
    let aborted = false;
    interruptPlayback({
      stopPlayback: () => {
        stopped = true;
      },
      abortTurn: () => {
        aborted = true;
      },
    });
    assert.equal(stopped, true);
    assert.equal(aborted, true);
    const voice = fs.readFileSync(
      path.resolve("src/hooks/use-jarvis-voice.ts"),
      "utf8",
    );
    assert.match(voice, /applyFinalVoiceTranscript/);
    assert.doesNotMatch(voice, /decideProposalRequest/);
  });

  it("keeps mic, playback, barge-in, and live transport in dedicated modules", () => {
    const voice = fs.readFileSync(
      path.resolve("src/hooks/use-jarvis-voice.ts"),
      "utf8",
    );
    assert.match(voice, /from "@\/hooks\/voice\/voice-mic"/);
    assert.match(voice, /from "@\/hooks\/voice\/voice-playback"/);
    assert.match(voice, /from "@\/hooks\/voice\/voice-barge-in"/);
    assert.match(voice, /from "@\/hooks\/voice\/voice-live-ws"/);
    assert.equal(
      liveVoiceWsUrl("https:", "127.0.0.1:3000"),
      "wss://127.0.0.1:3000/api/voice/realtime/ws",
    );
    assert.equal(
      audioFilenameForBlob(new Blob([], { type: "audio/mp4" })),
      "voice.mp4",
    );
    assert.equal(bargeInEnergyThreshold(0.1, 0.04), 0.152);
    assert.equal(bargeInSustained(0.2, 0.15, 0, 1000, 200).triggered, false);
    assert.equal(bargeInSustained(0.2, 0.15, 800, 1000, 200).triggered, true);
    assert.match(createTurnId(), /.+/);
  });
});
