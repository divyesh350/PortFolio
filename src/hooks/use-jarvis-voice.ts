/**
 * @file use-jarvis-voice.ts
 * @description Unified Voice AI hook for Today Neural Core Orb and Chat Voice Stage.
 *              Streams microphone audio energy at 60fps for reactive 3D/waveform visuals,
 *              captures live interim captions via Web Speech API when available, falls back
 *              cleanly to Groq Whisper / Gemini audio transcription + Edge TTS playback.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  SmartPauseDetector,
  createNoiseCleanedAudioPipeline,
  requestCleanMicStream,
  type CleanedAudioPipeline,
  type PausePhase,
} from "@/lib/audio-dsp";
import { voiceClient } from "@/lib/voice-client";
import {
  browserRecognitionBcp47,
  normalizeSpeechLocale,
  sttIso6391,
} from "@/lib/speech-locale";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

export interface VoiceTurnResult {
  transcript: string;
  reply: string;
  runId?: string;
  model: string;
  agents?: string[];
  regions?: string[];
  proposals?: TurnProposalDto[];
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  skillSuggestion?: SkillSuggestionDto | null;
  voiceEngine?: string | null;
}

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string; confidence?: number };
  }>;
}

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " code block ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*\|[-:\s|]+\|\s*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface UseJarvisVoiceOptions {
  agentId: string;
  providerOverride: string | null;
  modelOverride: string | null;
  sessionId?: string | null;
  autoSpeak?: boolean;
  defaultLiveMode?: boolean;
  silenceDurationMs?: number;
  speechLocale?: string;
  onEnergy?: (rms: number) => void;
  onTurnResult?: (res: VoiceTurnResult) => void;
}

export function useJarvisVoice({
  agentId,
  providerOverride,
  modelOverride,
  sessionId = null,
  autoSpeak = true,
  defaultLiveMode = true,
  silenceDurationMs = 700,
  speechLocale = "hinglish",
  onEnergy,
  onTurnResult,
}: UseJarvisVoiceOptions) {
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [pausePhase, setPausePhase] = useState<PausePhase>("listening");
  const [noiseFloor, setNoiseFloor] = useState(0.04);
  const [voiceEngineLabel, setVoiceEngineLabel] = useState<string | null>(null);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [lastTranscript, setLastTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [speakEnabled, setSpeakEnabled] = useState(autoSpeak);
  const [liveMode, setLiveMode] = useState(defaultLiveMode);
  const [prevDefaultLiveMode, setPrevDefaultLiveMode] =
    useState(defaultLiveMode);
  if (defaultLiveMode !== prevDefaultLiveMode) {
    setPrevDefaultLiveMode(defaultLiveMode);
    setLiveMode(defaultLiveMode);
  }
  const [bars, setBars] = useState<number[]>(() => new Array(16).fill(0.08));

  const voiceStateRef = useRef<VoiceState>("idle");
  const liveModeRef = useRef(defaultLiveMode);
  const shouldResumeListenRef = useRef(false);
  const autoSendingRef = useRef(false);
  const startListeningRef = useRef<(() => Promise<void>) | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const bargeStreamRef = useRef<MediaStream | null>(null);
  const bargePipelineRef = useRef<CleanedAudioPipeline | null>(null);
  const bargeRafRef = useRef<number | null>(null);
  const speechRecRef = useRef<SpeechRecLike | null>(null);
  const dspPipelineRef = useRef<CleanedAudioPipeline | null>(null);
  const pauseDetectorRef = useRef<SmartPauseDetector | null>(null);
  const speechLocaleRef = useRef(normalizeSpeechLocale(speechLocale));
  const silenceMsRef = useRef(silenceDurationMs);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const transcriptAccRef = useRef("");
  const finalTranscriptRef = useRef("");
  const finalConfidenceRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const noiseFloorRef = useRef(0.04);
  const onEnergyRef = useRef(onEnergy);
  const onTurnResultRef = useRef(onTurnResult);

  useEffect(() => {
    liveModeRef.current = liveMode;
  }, [liveMode]);

  useEffect(() => {
    speechLocaleRef.current = normalizeSpeechLocale(speechLocale);
  }, [speechLocale]);

  useEffect(() => {
    silenceMsRef.current = silenceDurationMs;
  }, [silenceDurationMs]);

  useEffect(() => {
    onEnergyRef.current = onEnergy;
  }, [onEnergy]);

  useEffect(() => {
    onTurnResultRef.current = onTurnResult;
  }, [onTurnResult]);

  const setVState = useCallback((next: VoiceState) => {
    voiceStateRef.current = next;
    setVoiceState(next);
  }, []);

  const stopEnergyLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    onEnergyRef.current?.(0);
    setBars(new Array(16).fill(0.08));
  }, []);

  const stopBargeInMonitor = useCallback(() => {
    if (bargeRafRef.current !== null) {
      cancelAnimationFrame(bargeRafRef.current);
      bargeRafRef.current = null;
    }
    bargePipelineRef.current?.close();
    bargePipelineRef.current = null;
    if (bargeStreamRef.current) {
      for (const track of bargeStreamRef.current.getTracks()) {
        track.stop();
      }
      bargeStreamRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    shouldResumeListenRef.current = false;
    stopBargeInMonitor();
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    voiceClient.stopClientFallback();
    stopEnergyLoop();
    if (voiceStateRef.current === "speaking") {
      setVState("idle");
    }
  }, [setVState, stopBargeInMonitor, stopEnergyLoop]);

  const releaseMic = useCallback(() => {
    if (speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
    }
    dspPipelineRef.current?.close();
    dspPipelineRef.current = null;
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    stopEnergyLoop();
  }, [stopEnergyLoop]);

  const startBargeInMonitor = useCallback(async () => {
    stopBargeInMonitor();
    if (
      !liveModeRef.current ||
      typeof navigator === "undefined" ||
      !navigator.mediaDevices
    ) {
      return;
    }
    try {
      const stream = await requestCleanMicStream();
      if (voiceStateRef.current !== "speaking") {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      bargeStreamRef.current = stream;
      const pipe = createNoiseCleanedAudioPipeline(stream);
      bargePipelineRef.current = pipe;
      let speechAboveSince = 0;
      const threshold = Math.max(0.24, noiseFloorRef.current * 3.0);

      const monitor = () => {
        if (voiceStateRef.current !== "speaking" || !liveModeRef.current) {
          stopBargeInMonitor();
          return;
        }
        const { voiceEnergy } = pipe.sampleSpeechBands();
        const now = Date.now();
        if (voiceEnergy >= threshold) {
          if (speechAboveSince === 0) speechAboveSince = now;
          if (now - speechAboveSince >= 260) {
            stopPlayback();
            void startListeningRef.current?.();
            return;
          }
        } else {
          speechAboveSince = 0;
        }
        bargeRafRef.current = requestAnimationFrame(monitor);
      };
      bargeRafRef.current = requestAnimationFrame(monitor);
    } catch {
      // Ignore if mic unavailable during playback
    }
  }, [stopBargeInMonitor, stopPlayback]);

  const playAudioBase64 = useCallback(
    async (b64: string, fallbackText?: string) => {
      stopPlayback();
      if (!b64) {
        if (fallbackText) {
          setVState("speaking");
          const cleanSpeech = stripMarkdownForSpeech(fallbackText).slice(
            0,
            600,
          );
          const finishUtt = () => {
            if (shouldResumeListenRef.current && liveModeRef.current) {
              shouldResumeListenRef.current = false;
              void startListeningRef.current?.();
            } else {
              setVState("idle");
            }
          };
          const played = await voiceClient.speakClientFallback(cleanSpeech, {
            preferKokoro: true,
            onEnd: finishUtt,
            onError: () => setVState("idle"),
          });
          if (!played) {
            setVState("idle");
          }
        } else {
          setVState("idle");
        }
        return;
      }

      try {
        const audio = new Audio(`data:audio/mpeg;base64,${b64}`);
        audioElRef.current = audio;
        setVState("speaking");

        // Drive energy bars gently during playback
        const tick = () => {
          if (!audioElRef.current || audioElRef.current.paused) {
            stopEnergyLoop();
            return;
          }
          const t = performance.now() * 0.01;
          const level = 0.35 + Math.abs(Math.sin(t)) * 0.45;
          onEnergyRef.current?.(level);
          setBars(
            Array.from(
              { length: 16 },
              (_, i) => 0.16 + Math.abs(Math.sin(t * 1.2 + i * 0.55)) * 0.72,
            ),
          );
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);

        audio.onended = () => {
          stopBargeInMonitor();
          stopEnergyLoop();
          audioElRef.current = null;
          if (shouldResumeListenRef.current && liveModeRef.current) {
            shouldResumeListenRef.current = false;
            void startListeningRef.current?.();
          } else {
            setVState("idle");
          }
        };
        audio.onerror = () => {
          stopBargeInMonitor();
          stopEnergyLoop();
          audioElRef.current = null;
          setVState("idle");
        };
        await audio.play();
        void startBargeInMonitor();
      } catch {
        stopBargeInMonitor();
        stopEnergyLoop();
        setVState("idle");
      }
    },
    [
      setVState,
      startBargeInMonitor,
      stopBargeInMonitor,
      stopEnergyLoop,
      stopPlayback,
    ],
  );

  const streamSpeechPlayback = useCallback(
    async (cleanText: string, signal?: AbortSignal) => {
      const clean = stripMarkdownForSpeech(cleanText).slice(0, 600);
      if (!clean) {
        setVState("idle");
        return;
      }
      stopPlayback();

      const finishPlayback = () => {
        stopBargeInMonitor();
        stopEnergyLoop();
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        audioElRef.current = null;
        if (shouldResumeListenRef.current && liveModeRef.current) {
          shouldResumeListenRef.current = false;
          void startListeningRef.current?.();
        } else {
          setVState("idle");
        }
      };

      const startEnergyTick = () => {
        const tick = () => {
          if (!audioElRef.current || audioElRef.current.paused) {
            stopEnergyLoop();
            return;
          }
          const t = performance.now() * 0.01;
          const level = 0.35 + Math.abs(Math.sin(t)) * 0.45;
          onEnergyRef.current?.(level);
          setBars(
            Array.from(
              { length: 16 },
              (_, i) => 0.16 + Math.abs(Math.sin(t * 1.2 + i * 0.55)) * 0.72,
            ),
          );
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      };

      try {
        const supportsMse =
          typeof MediaSource !== "undefined" &&
          MediaSource.isTypeSupported("audio/mpeg");
        if (supportsMse) {
          const mediaSource = new MediaSource();
          const url = URL.createObjectURL(mediaSource);
          objectUrlRef.current = url;
          const audio = new Audio(url);
          audioElRef.current = audio;
          setVState("speaking");

          audio.onended = finishPlayback;
          audio.onerror = () => {
            stopBargeInMonitor();
            stopEnergyLoop();
            if (objectUrlRef.current) {
              URL.revokeObjectURL(objectUrlRef.current);
              objectUrlRef.current = null;
            }
            audioElRef.current = null;
            setVState("idle");
          };

          await new Promise<void>((resolve, reject) => {
            const onOpen = () => {
              mediaSource.removeEventListener("sourceopen", onOpen);
              resolve();
            };
            const onErr = () => {
              mediaSource.removeEventListener("sourceopen", onOpen);
              reject(new Error("MediaSource failed to open"));
            };
            mediaSource.addEventListener("sourceopen", onOpen, { once: true });
            mediaSource.addEventListener("error", onErr, { once: true });
          });

          const sb = mediaSource.addSourceBuffer("audio/mpeg");
          const appendChunk = (chunk: Uint8Array) =>
            new Promise<void>((resolve, reject) => {
              const finish = () => {
                sb.removeEventListener("updateend", finish);
                sb.removeEventListener("error", fail);
                resolve();
              };
              const fail = () => {
                sb.removeEventListener("updateend", finish);
                sb.removeEventListener("error", fail);
                reject(new Error("SourceBuffer append failed"));
              };
              sb.addEventListener("updateend", finish, { once: true });
              sb.addEventListener("error", fail, { once: true });
              const copy = new Uint8Array(chunk.byteLength);
              copy.set(chunk);
              sb.appendBuffer(copy.buffer);
            });

          let startedPlay = false;
          for await (const frame of voiceClient.stream({
            text: clean,
            signal,
          })) {
            if (cancelledRef.current || signal?.aborted) return;
            if (frame.type === "meta" && frame.provider) {
              setVoiceEngineLabel(frame.provider);
            } else if (frame.type === "audio" && frame.chunk) {
              await appendChunk(frame.chunk);
              if (!startedPlay) {
                startedPlay = true;
                startEnergyTick();
                void audio.play();
                void startBargeInMonitor();
              }
            } else if (frame.type === "error") {
              throw new Error(frame.detail || "TTS stream error");
            }
          }
          if (mediaSource.readyState === "open") {
            mediaSource.endOfStream();
          }
          if (!startedPlay) {
            finishPlayback();
          }
          return;
        }

        // Non-MSE fallback: collect streamed chunks into a Blob URL
        const chunks: BlobPart[] = [];
        setVState("speaking");
        for await (const frame of voiceClient.stream({ text: clean, signal })) {
          if (cancelledRef.current || signal?.aborted) return;
          if (frame.type === "meta" && frame.provider) {
            setVoiceEngineLabel(frame.provider);
          } else if (frame.type === "audio" && frame.chunk) {
            const copy = new Uint8Array(frame.chunk.byteLength);
            copy.set(frame.chunk);
            chunks.push(copy.buffer);
          } else if (frame.type === "error") {
            throw new Error(frame.detail || "TTS stream error");
          }
        }
        if (chunks.length > 0) {
          const blobUrl = URL.createObjectURL(
            new Blob(chunks, { type: "audio/mpeg" }),
          );
          objectUrlRef.current = blobUrl;
          const audio = new Audio(blobUrl);
          audioElRef.current = audio;
          startEnergyTick();
          audio.onended = finishPlayback;
          audio.onerror = finishPlayback;
          await audio.play();
          void startBargeInMonitor();
          return;
        }
      } catch (err) {
        if (
          cancelledRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          setVState("idle");
          return;
        }
      }

      const played = await voiceClient.speakClientFallback(clean, {
        preferKokoro: true,
        onEnd: finishPlayback,
        onError: () => setVState("idle"),
      });
      if (!played) {
        setVState("idle");
      }
    },
    [
      setVState,
      startBargeInMonitor,
      stopBargeInMonitor,
      stopEnergyLoop,
      stopPlayback,
    ],
  );

  const speakText = useCallback(
    async (text: string) => {
      const clean = stripMarkdownForSpeech(text);
      if (!clean) return;
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      await streamSpeechPlayback(clean, ctrl.signal);
    },
    [streamSpeechPlayback],
  );

  const executeTextTurn = useCallback(
    async (transcript: string) => {
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      setVState("thinking");
      setError(null);
      try {
        const res = await fetch("/api/jarvis/turn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: transcript,
            saveMessages: true,
            agentId,
            sessionId: sessionId ?? undefined,
            providerOverride,
            modelOverride,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          if (cancelledRef.current) {
            setVState("idle");
            return;
          }
          const detail = (await res.json().catch(() => ({}))) as {
            detail?: string;
          };
          throw new Error(detail.detail || `Turn failed (${res.status})`);
        }
        const data = (await res.json()) as Omit<
          VoiceTurnResult,
          "transcript"
        > & {
          needsClarification?: boolean;
          cancelled?: boolean;
        };
        if (cancelledRef.current || data.cancelled) {
          setVState("idle");
          return;
        }
        const turnResult: VoiceTurnResult = {
          ...data,
          transcript,
        };
        setLastTranscript(transcript);
        onTurnResultRef.current?.(turnResult);
        shouldResumeListenRef.current = Boolean(
          liveModeRef.current || data.needsClarification,
        );
        if (speakEnabled && data.reply) {
          await streamSpeechPlayback(data.reply, ctrl.signal);
        } else if (shouldResumeListenRef.current) {
          shouldResumeListenRef.current = false;
          void startListeningRef.current?.();
        } else {
          setVState("idle");
        }
      } catch (err) {
        if (
          cancelledRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          setVState("idle");
          return;
        }
        setError(err instanceof Error ? err.message : "Voice turn error");
        setVState("idle");
      }
    },
    [
      agentId,
      modelOverride,
      providerOverride,
      sessionId,
      setVState,
      speakEnabled,
      streamSpeechPlayback,
    ],
  );

  const executeAudioBlob = useCallback(
    async (blob: Blob) => {
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      setVState("thinking");
      setError(null);
      try {
        const form = new FormData();
        form.append("file", blob, "voice.webm");
        form.append("agentId", agentId);
        if (sessionId) form.append("sessionId", sessionId);
        if (providerOverride) form.append("providerOverride", providerOverride);
        if (modelOverride) form.append("modelOverride", modelOverride);
        // Stream TTS via /api/voice/stream once reply text returns instead of waiting for full MP3 base64
        form.append("speakReply", "false");
        const lang = sttIso6391(speechLocaleRef.current);
        if (lang) form.append("language", lang);

        const res = await fetch("/api/jarvis/voice/audio-turn", {
          method: "POST",
          body: form,
          signal: ctrl.signal,
        });
        if (!res.ok) {
          if (cancelledRef.current) {
            setVState("idle");
            return;
          }
          const detail = (await res.json().catch(() => ({}))) as {
            detail?: string;
          };
          throw new Error(detail.detail || `Audio turn failed (${res.status})`);
        }
        const data = (await res.json()) as VoiceTurnResult & {
          audioBase64?: string | null;
          needsClarification?: boolean;
          cancelled?: boolean;
          ttsError?: string;
        };
        if (cancelledRef.current || data.cancelled) {
          setVState("idle");
          return;
        }
        setLastTranscript(data.transcript);
        if (data.ttsError) {
          setError(data.ttsError);
        }
        if (data.voiceEngine) {
          setVoiceEngineLabel(data.voiceEngine);
        }
        onTurnResultRef.current?.(data);
        shouldResumeListenRef.current = Boolean(
          liveModeRef.current || data.needsClarification,
        );
        if (speakEnabled) {
          if (data.audioBase64) {
            await playAudioBase64(
              data.audioBase64,
              stripMarkdownForSpeech(data.reply),
            );
          } else {
            await streamSpeechPlayback(data.reply, ctrl.signal);
          }
        } else if (shouldResumeListenRef.current) {
          shouldResumeListenRef.current = false;
          void startListeningRef.current?.();
        } else {
          setVState("idle");
        }
      } catch (err) {
        if (
          cancelledRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          setVState("idle");
          return;
        }
        setError(err instanceof Error ? err.message : "Voice turn error");
        setVState("idle");
      }
    },
    [
      agentId,
      modelOverride,
      playAudioBase64,
      providerOverride,
      sessionId,
      setVState,
      speakEnabled,
      streamSpeechPlayback,
    ],
  );

  const stopListeningAndSend = useCallback(() => {
    if (voiceStateRef.current !== "listening") return;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      releaseMic();
      setError("No audio recording in progress.");
      setVState("idle");
    }
  }, [releaseMic, setVState]);

  const startListening = useCallback(async () => {
    stopPlayback();
    setError(null);
    setInterimTranscript("");
    setPausePhase("calibrating");
    transcriptAccRef.current = "";
    finalTranscriptRef.current = "";
    finalConfidenceRef.current = 0;
    pauseDetectorRef.current = new SmartPauseDetector({
      baseSilenceMs: silenceMsRef.current,
    });
    pauseDetectorRef.current.reset(
      typeof performance !== "undefined" ? performance.now() : 0,
    );
    autoSendingRef.current = false;
    cancelledRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices) {
      setError("Microphone API is unavailable in this browser.");
      return;
    }

    try {
      const rawStream = await requestCleanMicStream();
      mediaStreamRef.current = rawStream;
      setVState("listening");

      // Web Audio DSP chain: High-Pass + Low-Pass + Compressor + Noise Gate + Speech-Band VAD
      const pipeline = createNoiseCleanedAudioPipeline(rawStream);
      dspPipelineRef.current = pipeline;

      let lastPhase: PausePhase = "calibrating";
      const meterLoop = () => {
        if (voiceStateRef.current !== "listening") return;
        const detector = pauseDetectorRef.current;
        if (!detector) return;
        const { voiceEnergy, bars: nextBars } = pipeline.sampleSpeechBands();
        onEnergyRef.current?.(voiceEnergy);
        setBars(nextBars);

        const snap = detector.update(
          voiceEnergy,
          transcriptAccRef.current,
          typeof performance !== "undefined" ? performance.now() : 0,
        );
        pipeline.applyNoiseGate(snap.speakingActive, snap.noiseFloor);
        noiseFloorRef.current = snap.noiseFloor;

        if (snap.phase !== lastPhase) {
          lastPhase = snap.phase;
          setPausePhase(snap.phase);
          setNoiseFloor(snap.noiseFloor);
        }

        if (
          liveModeRef.current &&
          snap.phase === "commit" &&
          !autoSendingRef.current
        ) {
          autoSendingRef.current = true;
          stopListeningAndSend();
          return;
        }

        rafRef.current = requestAnimationFrame(meterLoop);
      };
      rafRef.current = requestAnimationFrame(meterLoop);

      // Optional live interim Web Speech captions
      const SR =
        (
          window as unknown as {
            SpeechRecognition?: new () => SpeechRecLike;
            webkitSpeechRecognition?: new () => SpeechRecLike;
          }
        ).SpeechRecognition ||
        (
          window as unknown as {
            webkitSpeechRecognition?: new () => SpeechRecLike;
          }
        ).webkitSpeechRecognition;

      if (SR) {
        try {
          const sr = new SR();
          sr.continuous = true;
          sr.interimResults = true;
          sr.lang = browserRecognitionBcp47(speechLocaleRef.current);
          sr.onresult = (ev: SpeechRecEventLike) => {
            let full = "";
            let finalText = "";
            let confSum = 0;
            let confCount = 0;
            let allFinal = ev.results.length > 0;
            for (let i = 0; i < ev.results.length; i += 1) {
              const resItem = ev.results[i];
              const seg = resItem?.[0]?.transcript ?? "";
              full += `${seg} `;
              if (resItem?.isFinal) {
                finalText += `${seg} `;
                const conf = resItem[0]?.confidence;
                if (typeof conf === "number" && conf > 0) {
                  confSum += conf;
                  confCount += 1;
                }
              } else {
                allFinal = false;
              }
            }
            const trimmed = full.trim();
            if (trimmed) {
              pauseDetectorRef.current?.markTranscriptActivity(
                typeof performance !== "undefined" ? performance.now() : 0,
              );
            }
            transcriptAccRef.current = trimmed;
            if (allFinal && finalText.trim()) {
              finalTranscriptRef.current = finalText.trim();
              finalConfidenceRef.current =
                confCount > 0 ? confSum / confCount : 0;
            } else {
              finalConfidenceRef.current = 0;
            }
            setInterimTranscript(trimmed);
          };
          sr.onerror = () => {};
          sr.start();
          speechRecRef.current = sr;
        } catch {
          // ignore browser speech rec errors
        }
      }

      chunksRef.current = [];
      const recorder = new MediaRecorder(pipeline.cleanedStream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        if (cancelledRef.current) {
          chunksRef.current = [];
          transcriptAccRef.current = "";
          releaseMic();
          setVState("idle");
          return;
        }
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        const browserFinal = finalTranscriptRef.current.trim();
        const browserConf = finalConfidenceRef.current;
        releaseMic();
        if (browserFinal.length >= 2 && browserConf >= 0.78) {
          void executeTextTurn(browserFinal);
        } else if (blob.size > 256) {
          void executeAudioBlob(blob);
        } else {
          setError(
            "No speech captured — speak closer to the mic or check permissions.",
          );
          setVState("idle");
        }
      };
      recorder.start(250);
    } catch (err) {
      releaseMic();
      setVState("idle");
      setError(
        err instanceof Error ? err.message : "Microphone permission denied.",
      );
    }
  }, [
    executeAudioBlob,
    executeTextTurn,
    releaseMic,
    setVState,
    stopListeningAndSend,
    stopPlayback,
  ]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const stopAll = useCallback(() => {
    const wasThinking = voiceStateRef.current === "thinking";
    cancelledRef.current = true;
    shouldResumeListenRef.current = false;
    autoSendingRef.current = false;
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    chunksRef.current = [];
    transcriptAccRef.current = "";
    finalTranscriptRef.current = "";
    finalConfidenceRef.current = 0;
    setInterimTranscript("");

    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    releaseMic();
    stopPlayback();
    setVState("idle");

    if (wasThinking) {
      void fetch("/api/jarvis/runs/cancel-active", { method: "POST" }).catch(
        () => {},
      );
    }
  }, [releaseMic, setVState, stopPlayback]);

  const toggleListening = useCallback(() => {
    if (voiceStateRef.current === "listening") {
      stopListeningAndSend();
    } else if (voiceStateRef.current === "thinking") {
      stopAll();
    } else if (voiceStateRef.current === "speaking") {
      // Barge-in: interrupt playback and immediately resume listening
      stopPlayback();
      void startListening();
    } else if (voiceStateRef.current === "idle") {
      void startListening();
    }
  }, [startListening, stopAll, stopListeningAndSend, stopPlayback]);

  useEffect(() => {
    return () => {
      turnAbortRef.current?.abort();
      releaseMic();
      stopPlayback();
    };
  }, [releaseMic, stopPlayback]);

  return {
    voiceState,
    pausePhase,
    noiseFloor,
    voiceEngineLabel,
    interimTranscript,
    lastTranscript,
    error,
    bars,
    speakEnabled,
    setSpeakEnabled,
    liveMode,
    setLiveMode,
    startListening,
    stopListeningAndSend,
    toggleListening,
    stopPlayback,
    stopAll,
    speakText,
  };
}
