/**
 * @file audio-dsp.ts
 * @description Browser Web Audio noise-suppression DSP pipeline and adaptive
 *              smart-pause Voice Activity Detection (VAD) for live AI voice calls.
 *
 * @responsibilities
 * - Request echo-cancelled, noise-suppressed mono microphone input.
 * - Apply High-Pass (95 Hz), Low-Pass (7.6 kHz), DynamicsCompressor, and an
 *   adaptive soft Noise Gate before feeding `MediaRecorder`.
 * - Focus VAD energy calculations on the human speech band (300 Hz - 3400 Hz).
 * - Distinguish thinking pauses (e.g. trailing "and", "um", commas) from
 *   completed instructions so the AI feels natural and responsive.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

export type PausePhase =
  "calibrating" | "listening" | "speaking" | "thinking_pause" | "commit";

export interface SmartPauseOptions {
  baseSilenceMs?: number;
  thinkingSilenceMs?: number;
  sentenceEndSilenceMs?: number;
  minSpeechMs?: number;
  calibrationMs?: number;
  /** Force send after caption unchanged this long (noisy rooms). */
  autoSendCapMs?: number;
  /** Longer cap when caption ends with and/um/comma. */
  autoSendExtendedMs?: number;
  /** Hard ceiling for caption-stability auto-send. */
  autoSendAbsoluteMs?: number;
  /** Max utterance duration when browser captions are unavailable. */
  maxUtteranceMs?: number;
  /** Hard stop for any utterance, regardless of caption churn. */
  utteranceCeilingMs?: number;
  /** Auto-send when no browser caption arrived this turn. */
  noCaptionCapMs?: number;
}

const ENERGY_PLATEAU_MS = 1500;
const ENERGY_PLATEAU_BAND = 0.15;

export type EndpointReason =
  | "caption-stable"
  | "utterance-ceiling"
  | "no-caption-cap"
  | "energy-plateau"
  | "max-utterance"
  | "silence";

/** Only reset caption-stability timing when the transcript grows or shifts materially. */
export function transcriptAdvancesCaptionTimer(
  previous: string,
  next: string,
): boolean {
  const prev = previous.trim();
  const trimmed = next.trim();
  if (!trimmed) return false;
  if (trimmed === prev) return false;
  if (prev.length === 0 && trimmed.length >= 2) return true;
  if (trimmed.length >= prev.length + 2) return true;
  if (prev.toLowerCase() === trimmed.toLowerCase()) return false;
  if (Math.abs(trimmed.length - prev.length) >= 2) return true;
  return false;
}

/** Shorter extension list for hard auto-send cap (not the full thinking-pause regex). */
const AUTO_SEND_EXTENSION_RE = /(?:,|\b(?:and|um|uh|so))\s*$/i;

export function isAutoSendExtensionTranscript(transcript: string): boolean {
  const trimmed = transcript.trim();
  if (!trimmed) return false;
  return AUTO_SEND_EXTENSION_RE.test(trimmed);
}

export interface SmartPauseSnapshot {
  phase: PausePhase;
  voiceEnergy: number;
  noiseFloor: number;
  speakingActive: boolean;
  hasSpoken: boolean;
  commitReason?: EndpointReason | null;
}

const TRAILING_HESITATION_RE =
  /(?:,|\.\.\.|-|\b(?:um|uh|erm|hmm|wait|like|so|and|but|or|because|then|actually|maybe|well))\s*$/i;
const SENTENCE_END_RE = /[.?!]\s*$/;

export function isThinkingPauseTranscript(transcript: string): boolean {
  const trimmed = transcript.trim();
  if (!trimmed) return false;
  return TRAILING_HESITATION_RE.test(trimmed);
}

export function isCompletedSentenceTranscript(transcript: string): boolean {
  const trimmed = transcript.trim();
  if (!trimmed) return false;
  return SENTENCE_END_RE.test(trimmed);
}

/**
 * Adaptive Voice Activity & Smart Pause Detector with ambient noise-floor
 * calibration, hysteresis, hangover smoothing, and hesitation awareness.
 */
export class SmartPauseDetector {
  private readonly baseSilenceMs: number;
  private readonly thinkingSilenceMs: number;
  private readonly sentenceEndSilenceMs: number;
  private readonly minSpeechMs: number;
  private readonly calibrationMs: number;
  private readonly autoSendCapMs: number;
  private readonly autoSendExtendedMs: number;
  private readonly autoSendAbsoluteMs: number;
  private readonly maxUtteranceMs: number;
  private readonly utteranceCeilingMs: number;
  private readonly noCaptionCapMs: number;

  private startedAt = 0;
  private noiseFloor = 0.04;
  private speakingActive = false;
  private hasSpoken = false;
  private speechStartedAt = 0;
  /** Real utterance start for ceiling / no-caption caps (not noise bursts). */
  private utteranceStartedAt = 0;
  private totalSpeechMs = 0;
  private lastSpeechAt = 0;
  private lastFrameAt = 0;
  private lastTranscript = "";
  private lastCaptionAt = 0;
  private captionEverReceived = false;
  private energyMean = 0;
  private energySamples = 0;
  private plateauBandSince: number | null = null;

  constructor(options: SmartPauseOptions = {}) {
    this.baseSilenceMs = options.baseSilenceMs ?? 700;
    this.thinkingSilenceMs = options.thinkingSilenceMs ?? 1800;
    this.sentenceEndSilenceMs = options.sentenceEndSilenceMs ?? 450;
    this.minSpeechMs = options.minSpeechMs ?? 200;
    this.calibrationMs = options.calibrationMs ?? 280;
    this.autoSendCapMs = options.autoSendCapMs ?? 1600;
    this.autoSendExtendedMs = options.autoSendExtendedMs ?? 2400;
    this.autoSendAbsoluteMs = options.autoSendAbsoluteMs ?? 3000;
    this.maxUtteranceMs = options.maxUtteranceMs ?? 20000;
    this.utteranceCeilingMs = options.utteranceCeilingMs ?? 12000;
    this.noCaptionCapMs = options.noCaptionCapMs ?? 6000;
  }

  private resetEnergyPlateau(): void {
    this.energyMean = 0;
    this.energySamples = 0;
    this.plateauBandSince = null;
  }

  private ensureUtteranceStartedAt(clock: number): void {
    if (this.utteranceStartedAt > 0) return;
    if (this.speechStartedAt > 0) {
      this.utteranceStartedAt = Math.min(
        this.speechStartedAt,
        clock - this.totalSpeechMs,
      );
    } else {
      this.utteranceStartedAt = clock - this.totalSpeechMs;
    }
  }

  private commitSnapshot(
    voiceEnergy: number,
    reason: EndpointReason,
  ): SmartPauseSnapshot {
    return {
      phase: "commit",
      voiceEnergy,
      noiseFloor: this.noiseFloor,
      speakingActive: false,
      hasSpoken: true,
      commitReason: reason,
    };
  }

  private noteCaptionChange(cleaned: string, clock: number): void {
    if (!cleaned) return;
    if (cleaned.length >= 2) {
      this.captionEverReceived = true;
    }
    if (!transcriptAdvancesCaptionTimer(this.lastTranscript, cleaned)) {
      return;
    }
    this.lastTranscript = cleaned;
    this.lastCaptionAt = clock;
  }

  private captionStabilityCapMs(transcript: string): number {
    const base = isAutoSendExtensionTranscript(transcript)
      ? this.autoSendExtendedMs
      : this.autoSendCapMs;
    return Math.min(base, this.autoSendAbsoluteMs);
  }

  private updateEnergyPlateauState(voiceEnergy: number, clock: number): void {
    this.energySamples += 1;
    this.energyMean +=
      (voiceEnergy - this.energyMean) / Math.max(1, this.energySamples);
    const mean = this.energyMean;
    if (mean <= 0.01) {
      this.plateauBandSince = null;
      return;
    }
    const relativeDelta = Math.abs(voiceEnergy - mean) / mean;
    if (relativeDelta <= ENERGY_PLATEAU_BAND) {
      if (this.plateauBandSince === null) {
        this.plateauBandSince = clock;
      }
    } else {
      this.plateauBandSince = null;
    }
  }

  private energyPlateauSatisfied(clock: number): boolean {
    if (
      this.utteranceStartedAt <= 0 ||
      this.captionEverReceived ||
      this.plateauBandSince === null
    ) {
      return false;
    }
    if (clock - this.utteranceStartedAt < ENERGY_PLATEAU_MS) {
      return false;
    }
    return clock - this.plateauBandSince >= ENERGY_PLATEAU_MS;
  }

  private tryForcedCommit(
    voiceEnergy: number,
    transcript: string,
    clock: number,
  ): SmartPauseSnapshot | null {
    if (
      this.utteranceStartedAt > 0 &&
      clock - this.utteranceStartedAt >= this.utteranceCeilingMs
    ) {
      return this.commitSnapshot(voiceEnergy, "utterance-ceiling");
    }

    const trimmed = (transcript.trim() || this.lastTranscript).trim();

    if (trimmed.length >= 2 && this.lastCaptionAt > 0) {
      const stableMs = clock - this.lastCaptionAt;
      if (stableMs >= this.captionStabilityCapMs(trimmed)) {
        return this.commitSnapshot(voiceEnergy, "caption-stable");
      }
    }

    if (!this.captionEverReceived && this.utteranceStartedAt > 0) {
      const utteranceAge = clock - this.utteranceStartedAt;
      if (utteranceAge >= this.noCaptionCapMs) {
        return this.commitSnapshot(voiceEnergy, "no-caption-cap");
      }
      this.updateEnergyPlateauState(voiceEnergy, clock);
      if (this.energyPlateauSatisfied(clock)) {
        return this.commitSnapshot(voiceEnergy, "energy-plateau");
      }
      if (utteranceAge >= this.maxUtteranceMs) {
        return this.commitSnapshot(voiceEnergy, "max-utterance");
      }
    } else if (
      !this.captionEverReceived &&
      this.utteranceStartedAt > 0 &&
      clock - this.utteranceStartedAt >= this.maxUtteranceMs
    ) {
      return this.commitSnapshot(voiceEnergy, "max-utterance");
    }

    return null;
  }

  reset(now?: number): void {
    const ts =
      now ?? (typeof performance !== "undefined" ? performance.now() : 0);
    this.startedAt = ts;
    this.noiseFloor = 0.04;
    this.speakingActive = false;
    this.hasSpoken = false;
    this.speechStartedAt = 0;
    this.utteranceStartedAt = 0;
    this.totalSpeechMs = 0;
    this.lastSpeechAt = ts;
    this.lastFrameAt = ts;
    this.lastTranscript = "";
    this.lastCaptionAt = 0;
    this.captionEverReceived = false;
    this.resetEnergyPlateau();
  }

  /** Reset utterance state for the next turn in a live call without re-calibrating noiseFloor. */
  resetTurn(now?: number): void {
    const ts =
      now ?? (typeof performance !== "undefined" ? performance.now() : 0);
    this.startedAt = ts - this.calibrationMs - 1;
    this.speakingActive = false;
    this.hasSpoken = false;
    this.speechStartedAt = 0;
    this.utteranceStartedAt = 0;
    this.totalSpeechMs = 0;
    this.lastSpeechAt = ts;
    this.lastFrameAt = ts;
    this.lastTranscript = "";
    this.lastCaptionAt = 0;
    this.captionEverReceived = false;
    this.resetEnergyPlateau();
  }

  markTranscriptActivity(now?: number, transcript?: string): void {
    const ts =
      now ?? (typeof performance !== "undefined" ? performance.now() : 0);
    if (transcript !== undefined) {
      const cleaned = transcript.trim();
      if (cleaned) {
        if (cleaned === this.lastTranscript) {
          return;
        }
        if (!transcriptAdvancesCaptionTimer(this.lastTranscript, cleaned)) {
          if (cleaned.length >= 2) {
            this.captionEverReceived = true;
          }
        } else {
          this.noteCaptionChange(cleaned, ts);
        }
      }
    }
    if (!this.hasSpoken) {
      this.ensureUtteranceStartedAt(ts);
    }
    this.hasSpoken = true;
    this.totalSpeechMs = Math.max(this.totalSpeechMs, this.minSpeechMs);
    this.lastSpeechAt = ts;
  }

  update(
    voiceEnergy: number,
    transcript = "",
    now?: number,
  ): SmartPauseSnapshot {
    const clock =
      now ?? (typeof performance !== "undefined" ? performance.now() : 0);
    if (this.startedAt === 0) {
      this.startedAt = clock;
      this.lastSpeechAt = clock;
      this.lastFrameAt = clock;
    }
    const dt = Math.max(0, Math.min(250, clock - this.lastFrameAt));
    this.lastFrameAt = clock;

    const calibrating = clock - this.startedAt < this.calibrationMs;
    if (calibrating) {
      // If the user starts speaking immediately, exit calibration rather than inflating noiseFloor
      if (voiceEnergy >= 0.22) {
        this.startedAt = clock - this.calibrationMs;
      } else {
        this.noiseFloor = Math.min(
          0.12,
          this.noiseFloor * 0.8 + Math.min(voiceEnergy, 0.12) * 0.2,
        );
        return {
          phase: "calibrating",
          voiceEnergy,
          noiseFloor: this.noiseFloor,
          speakingActive: false,
          hasSpoken: false,
        };
      }
    }

    const onsetThreshold = Math.max(0.085, this.noiseFloor * 1.9 + 0.035);
    const sustainThreshold = Math.max(0.07, this.noiseFloor * 1.6 + 0.03);

    if (!this.speakingActive && voiceEnergy >= onsetThreshold) {
      this.speakingActive = true;
      if (this.speechStartedAt === 0) {
        this.speechStartedAt = clock;
      }
      this.lastSpeechAt = clock;
    } else if (this.speakingActive && voiceEnergy >= sustainThreshold) {
      this.lastSpeechAt = clock;
      this.totalSpeechMs += dt;
      if (
        this.totalSpeechMs >= this.minSpeechMs ||
        transcript.trim().length >= 2
      ) {
        if (!this.hasSpoken) {
          this.ensureUtteranceStartedAt(clock);
        }
        this.hasSpoken = true;
      }
    } else if (this.speakingActive && voiceEnergy < sustainThreshold) {
      // Allow 180ms hangover before dropping speakingActive so consonant gaps stay smooth
      if (clock - this.lastSpeechAt > 180) {
        this.speakingActive = false;
        const trimmedTranscript = transcript.trim();
        if (this.totalSpeechMs < this.minSpeechMs && !trimmedTranscript) {
          // Transient cough/click ignored
          this.totalSpeechMs = 0;
          this.speechStartedAt = 0;
          this.utteranceStartedAt = 0;
          this.resetEnergyPlateau();
        } else if (!this.hasSpoken) {
          if (
            trimmedTranscript.length >= 2 &&
            this.speechStartedAt > 0 &&
            this.utteranceStartedAt === 0
          ) {
            this.utteranceStartedAt = this.speechStartedAt;
          }
          this.speechStartedAt = 0;
        }
      }
    } else if (!this.speakingActive) {
      // Slowly adapt ambient noise floor while user is silent
      this.noiseFloor = Math.min(
        0.16,
        this.noiseFloor * 0.96 + Math.min(voiceEnergy, onsetThreshold) * 0.04,
      );
    }

    if (!this.hasSpoken) {
      return {
        phase:
          this.speakingActive && clock - this.speechStartedAt > 40
            ? "speaking"
            : "listening",
        voiceEnergy,
        noiseFloor: this.noiseFloor,
        speakingActive: this.speakingActive,
        hasSpoken: false,
      };
    }

    const incoming = transcript.trim();
    if (incoming) {
      this.noteCaptionChange(incoming, clock);
    }

    const forced = this.tryForcedCommit(voiceEnergy, transcript, clock);
    if (forced) return forced;

    const silenceMs = clock - this.lastSpeechAt;
    if (this.speakingActive || silenceMs < 180) {
      return {
        phase: "speaking",
        voiceEnergy,
        noiseFloor: this.noiseFloor,
        speakingActive: true,
        hasSpoken: true,
      };
    }

    const targetSilenceMs = isThinkingPauseTranscript(transcript)
      ? this.thinkingSilenceMs
      : isCompletedSentenceTranscript(transcript)
        ? this.sentenceEndSilenceMs
        : this.baseSilenceMs;

    if (silenceMs >= targetSilenceMs) {
      return this.commitSnapshot(voiceEnergy, "silence");
    }

    return {
      phase: "thinking_pause",
      voiceEnergy,
      noiseFloor: this.noiseFloor,
      speakingActive: false,
      hasSpoken: true,
    };
  }
}

export interface CleanMicConstraints {
  autoGainControl?: boolean;
}

export async function requestCleanMicStream(
  constraints: CleanMicConstraints = {},
): Promise<MediaStream> {
  const autoGainControl = constraints.autoGainControl ?? false;
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl,
      channelCount: 1,
    },
  });
}

export interface CleanedAudioPipeline {
  context: AudioContext;
  cleanedStream: MediaStream;
  sampleSpeechBands: (barsOut?: number[]) => {
    voiceEnergy: number;
    bars: number[];
  };
  applyNoiseGate: (speechActive: boolean, noiseFloor: number) => void;
  close: () => void;
}

/**
 * Build a Web Audio DSP chain (High-Pass -> Low-Pass -> Compressor -> Soft Noise Gate)
 * producing both a cleaned MediaStream for STT/MediaRecorder and speech-band FFT metrics.
 */
export function createNoiseCleanedAudioPipeline(
  rawStream: MediaStream,
): CleanedAudioPipeline {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  const source = ctx.createMediaStreamSource(rawStream);

  // Strip sub-95Hz AC hum, mic thumps, and desk rumble
  const highPass = ctx.createBiquadFilter();
  highPass.type = "highpass";
  highPass.frequency.value = 95;
  highPass.Q.value = 0.7;

  // Attenuate >7.6kHz hiss while preserving vocal consonants
  const lowPass = ctx.createBiquadFilter();
  lowPass.type = "lowpass";
  lowPass.frequency.value = 7600;
  lowPass.Q.value = 0.7;

  // Even out quiet vs loud speech before STT
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -26;
  compressor.knee.value = 18;
  compressor.ratio.value = 3.5;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.18;

  // Soft noise gate reducing background hiss during pauses
  const gate = ctx.createGain();
  gate.gain.value = 1.0;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.45;

  const dest = ctx.createMediaStreamDestination();

  source.connect(highPass);
  highPass.connect(lowPass);
  // Tap VAD analyser BEFORE the compressor so quiet room noise is not compressed upward into speech energy
  lowPass.connect(analyser);
  lowPass.connect(compressor);
  compressor.connect(gate);
  gate.connect(dest);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  // Compute FFT bin range corresponding to human vocal band (~250Hz - 3600Hz)
  const binHz = ctx.sampleRate / analyser.fftSize;
  const minBin = Math.max(1, Math.floor(250 / binHz));
  const maxBin = Math.min(freqData.length - 1, Math.ceil(3600 / binHz));

  return {
    context: ctx,
    cleanedStream: dest.stream,
    sampleSpeechBands: (barsOut) => {
      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);

      let voiceSum = 0;
      let voiceCount = 0;
      const topBins: number[] = [];
      for (let b = minBin; b <= maxBin; b += 1) {
        const val = (freqData[b] ?? 0) / 255;
        voiceSum += val;
        voiceCount += 1;
        topBins.push(val);
      }
      topBins.sort((a, b) => b - a);
      const topK = topBins.slice(0, 4);
      const topMean =
        topK.length > 0 ? topK.reduce((s, v) => s + v, 0) / topK.length : 0;
      const bandMean = voiceSum / Math.max(1, voiceCount);

      let sqSum = 0;
      for (let i = 0; i < timeData.length; i += 1) {
        const centered = ((timeData[i] ?? 128) - 128) / 128;
        sqSum += centered * centered;
      }
      const timeRms = Math.sqrt(sqSum / Math.max(1, timeData.length));

      // Blend full-band average with top-4 vocal formant bins and time-domain RMS
      // so quiet laptop/headset mics reliably cross VAD onset without false-triggering on room hum
      const voiceEnergy = Math.min(
        1,
        Math.max(bandMean * 1.55, topMean * 0.95, timeRms * 2.2),
      );

      const bars = barsOut ?? new Array<number>(16);
      const step = Math.max(1, Math.floor((maxBin - minBin + 1) / 16));
      for (let i = 0; i < 16; i += 1) {
        const idx = Math.min(maxBin, minBin + i * step);
        bars[i] = Math.max(0.08, (freqData[idx] ?? 0) / 255);
      }
      return { voiceEnergy, bars };
    },
    applyNoiseGate: (speechActive, noiseFloor) => {
      const targetGain = speechActive ? 1.0 : noiseFloor > 0.14 ? 0.2 : 0.45;
      const now = ctx.currentTime;
      gate.gain.setTargetAtTime(targetGain, now, speechActive ? 0.015 : 0.12);
    },
    close: () => {
      try {
        source.disconnect();
        gate.disconnect();
      } catch {
        // ignore
      }
      void ctx.close().catch(() => {});
    },
  };
}
