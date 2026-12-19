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
  type EndpointReason,
  type PausePhase,
} from "@/lib/audio-dsp";
import { voiceClient } from "@/lib/voice-client";
import {
  DEFAULT_SPEECH_LOCALE,
  browserRecognitionBcp47,
  reliableBrowserFinal,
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
import { SpeechRecognitionRestartState } from "@/lib/speech-captions";

export type LiveEndpointReason = EndpointReason | "send-now";
import {
  DEFAULT_LIVE_CALL_CONFIG,
  type LiveCallConfig,
} from "@/lib/voice-provider";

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
  mediaAction?: Record<string, unknown> | null;
  jobListings?: Array<Record<string, unknown>> | null;
  turnId?: string | null;
}

function createTurnId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `turn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*\|[-:\s|]+\|\s*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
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
  liveCall?: Partial<LiveCallConfig>;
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
  speechLocale = DEFAULT_SPEECH_LOCALE,
  liveCall,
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
  const [captionStatus, setCaptionStatus] = useState<string | null>(null);
  const [usingServerTranscription, setUsingServerTranscription] =
    useState(false);
  const [autoSendCapMs, setAutoSendCapMs] = useState(
    liveCall?.autoSendCapMs ?? DEFAULT_LIVE_CALL_CONFIG.autoSendCapMs,
  );
  const [lastEndpointReason, setLastEndpointReason] =
    useState<LiveEndpointReason | null>(null);
  const [canRetryAudio, setCanRetryAudio] = useState(false);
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
  const inLiveCallRef = useRef(false);
  const shouldResumeListenRef = useRef(false);
  const autoSendingRef = useRef(false);
  const startListeningRef = useRef<(() => Promise<void>) | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const bargeStreamRef = useRef<MediaStream | null>(null);
  const bargePipelineRef = useRef<CleanedAudioPipeline | null>(null);
  const bargeTimerRef = useRef<number | null>(null);
  const vadTimerRef = useRef<number | null>(null);
  const liveWsRef = useRef<WebSocket | null>(null);
  const speechRecRef = useRef<SpeechRecLike | null>(null);
  const dspPipelineRef = useRef<CleanedAudioPipeline | null>(null);
  const pauseDetectorRef = useRef<SmartPauseDetector | null>(null);
  const speechLocaleRef = useRef(normalizeSpeechLocale(speechLocale));
  const silenceMsRef = useRef(silenceDurationMs);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const transcriptAccRef = useRef("");
  const finalTranscriptRef = useRef("");
  const finalConfidenceRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const noiseFloorRef = useRef(0.04);
  const onEnergyRef = useRef(onEnergy);
  const onTurnResultRef = useRef(onTurnResult);
  const liveCallRef = useRef<LiveCallConfig>({
    ...DEFAULT_LIVE_CALL_CONFIG,
    ...liveCall,
  });
  const speechRestartRef = useRef(new SpeechRecognitionRestartState());
  const speechRestartTimerRef = useRef<number | null>(null);
  const lastAudioBlobRef = useRef<Blob | null>(null);
  const lastAudioTurnIdRef = useRef<string | null>(null);

  const buildPauseDetectorOptions = useCallback(() => {
    const lc = liveCallRef.current;
    return {
      baseSilenceMs: silenceMsRef.current,
      autoSendCapMs: lc.autoSendCapMs,
      autoSendExtendedMs: lc.autoSendExtendedMs,
      autoSendAbsoluteMs: lc.autoSendAbsoluteMs,
      maxUtteranceMs: lc.maxUtteranceMs,
      utteranceCeilingMs: lc.utteranceCeilingMs,
      noCaptionCapMs: lc.noCaptionCapMs,
    };
  }, []);

  useEffect(() => {
    liveCallRef.current = { ...DEFAULT_LIVE_CALL_CONFIG, ...liveCall };
    setAutoSendCapMs(
      liveCallRef.current.autoSendCapMs ??
        DEFAULT_LIVE_CALL_CONFIG.autoSendCapMs,
    );
  }, [liveCall]);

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
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("jarvis:voice-state", { detail: { state: next } }),
      );
    }
  }, []);

  const stopEnergyLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    onEnergyRef.current?.(0);
    setBars(new Array(16).fill(0.08));
  }, []);

  const stopBargeInMonitor = useCallback(() => {
    if (bargeTimerRef.current !== null) {
      window.clearInterval(bargeTimerRef.current);
      bargeTimerRef.current = null;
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
    if (liveWsRef.current && liveWsRef.current.readyState === WebSocket.OPEN) {
      try {
        liveWsRef.current.send(JSON.stringify({ type: "cancel" }));
      } catch {
        // ignore
      }
    }
    if (audioElRef.current) {
      const audio = audioElRef.current;
      audioElRef.current = null;
      audio.onplaying = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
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

  const clearSpeechRestartTimer = useCallback(() => {
    if (speechRestartTimerRef.current !== null) {
      window.clearTimeout(speechRestartTimerRef.current);
      speechRestartTimerRef.current = null;
    }
  }, []);

  const stopUtteranceCapture = useCallback(() => {
    clearSpeechRestartTimer();
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (speechRecRef.current) {
      speechRestartRef.current.markIntentionalStop();
      try {
        speechRecRef.current.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
    }
    mediaRecorderRef.current = null;
    stopEnergyLoop();
  }, [clearSpeechRestartTimer, stopEnergyLoop]);

  const releaseMic = useCallback(() => {
    inLiveCallRef.current = false;
    stopUtteranceCapture();
    dspPipelineRef.current?.close();
    dspPipelineRef.current = null;
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (liveWsRef.current) {
      try {
        liveWsRef.current.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
  }, [stopUtteranceCapture]);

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
      let pipe = dspPipelineRef.current;
      if (!pipe) {
        const stream = await requestCleanMicStream({
          autoGainControl: liveCallRef.current.micAutoGainControl,
        });
        if (voiceStateRef.current !== "speaking") {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        bargeStreamRef.current = stream;
        pipe = createNoiseCleanedAudioPipeline(stream);
        bargePipelineRef.current = pipe;
      }
      if (pipe.context.state === "suspended") {
        void pipe.context.resume().catch(() => {});
      }
      let speechAboveSince = 0;
      const lc = liveCallRef.current;
      const threshold = Math.max(
        lc.bargeInMinEnergy,
        noiseFloorRef.current * 2.8 + 0.04,
      );
      const sustainMs = lc.bargeInSustainMs;

      bargeTimerRef.current = window.setInterval(() => {
        if (voiceStateRef.current !== "speaking" || !liveModeRef.current) {
          stopBargeInMonitor();
          return;
        }
        const { voiceEnergy } = pipe.sampleSpeechBands();
        const now = Date.now();
        if (voiceEnergy >= threshold) {
          if (speechAboveSince === 0) speechAboveSince = now;
          if (now - speechAboveSince >= sustainMs) {
            stopPlayback();
            void startListeningRef.current?.();
          }
        } else {
          speechAboveSince = 0;
        }
      }, 40);
    } catch {
      // Ignore if mic unavailable during playback
    }
  }, [stopBargeInMonitor, stopPlayback]);

  const playAudioBase64 = useCallback(
    async (b64: string, fallbackText?: string) => {
      const resumeAfterPlayback = shouldResumeListenRef.current;
      stopPlayback();
      shouldResumeListenRef.current = resumeAfterPlayback;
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
        audioElRef.current = null;
        if (fallbackText) {
          const cleanSpeech = stripMarkdownForSpeech(fallbackText).slice(
            0,
            600,
          );
          const played = await voiceClient.speakClientFallback(cleanSpeech, {
            preferKokoro: true,
            onEnd: () => {
              if (shouldResumeListenRef.current && liveModeRef.current) {
                shouldResumeListenRef.current = false;
                void startListeningRef.current?.();
              } else {
                setVState("idle");
              }
            },
            onError: () => setVState("idle"),
          });
          if (played) return;
        }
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
      const resumeAfterPlayback = shouldResumeListenRef.current;
      stopPlayback();
      shouldResumeListenRef.current = resumeAfterPlayback;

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

      const collectedChunks: BlobPart[] = [];
      let streamMetaReceived = false;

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
          audio.onplaying = () => {
            if (audioElRef.current !== audio) return;
            audio.onplaying = null;
            setVState("speaking");
            startEnergyTick();
            void startBargeInMonitor();
          };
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

          let playbackStart: Promise<void> | undefined;
          let msePlayFailed = false;
          for await (const frame of voiceClient.stream({
            text: clean,
            signal,
          })) {
            if (cancelledRef.current || signal?.aborted) return;
            if (frame.type === "meta" && frame.provider) {
              streamMetaReceived = true;
              setVoiceEngineLabel(frame.provider);
            } else if (frame.type === "audio" && frame.chunk) {
              const copy = new Uint8Array(frame.chunk.byteLength);
              copy.set(frame.chunk);
              collectedChunks.push(copy.buffer);
              if (!msePlayFailed) {
                try {
                  await appendChunk(frame.chunk);
                  // The decoder may need later chunks before play() resolves.
                  playbackStart ??= audio.play().catch(() => {
                    msePlayFailed = true;
                  });
                } catch {
                  msePlayFailed = true;
                  audio.pause();
                }
              }
            } else if (frame.type === "error") {
              throw new Error(frame.detail || "TTS stream error");
            }
          }
          if (audioElRef.current !== audio || signal?.aborted) return;
          if (
            !msePlayFailed &&
            playbackStart &&
            mediaSource.readyState === "open"
          ) {
            mediaSource.endOfStream();
            await playbackStart;
            if (audioElRef.current !== audio || signal?.aborted) return;
            if (!msePlayFailed) return;
          }
          audio.pause();
          if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
          }
          audioElRef.current = null;
          stopEnergyLoop();
        }

        // Non-MSE or MSE-fallback: play collected chunks or stream directly into a Blob URL
        if (collectedChunks.length === 0 && !streamMetaReceived) {
          setVState("speaking");
          for await (const frame of voiceClient.stream({
            text: clean,
            signal,
          })) {
            if (cancelledRef.current || signal?.aborted) return;
            if (frame.type === "meta" && frame.provider) {
              setVoiceEngineLabel(frame.provider);
            } else if (frame.type === "audio" && frame.chunk) {
              const copy = new Uint8Array(frame.chunk.byteLength);
              copy.set(frame.chunk);
              collectedChunks.push(copy.buffer);
            } else if (frame.type === "error") {
              throw new Error(frame.detail || "TTS stream error");
            }
          }
        }
        if (collectedChunks.length > 0) {
          const blobUrl = URL.createObjectURL(
            new Blob(collectedChunks, { type: "audio/mpeg" }),
          );
          objectUrlRef.current = blobUrl;
          const audio = new Audio(blobUrl);
          audioElRef.current = audio;
          setVState("speaking");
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
          signal?.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        if (collectedChunks.length > 0) {
          try {
            const blobUrl = URL.createObjectURL(
              new Blob(collectedChunks, { type: "audio/mpeg" }),
            );
            objectUrlRef.current = blobUrl;
            const audio = new Audio(blobUrl);
            audioElRef.current = audio;
            setVState("speaking");
            startEnergyTick();
            audio.onended = finishPlayback;
            audio.onerror = finishPlayback;
            await audio.play();
            void startBargeInMonitor();
            return;
          } catch {
            // Fall through to client TTS fallback
          }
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

  const ensureLiveWs = useCallback(async (): Promise<WebSocket | null> => {
    const existing = liveWsRef.current;
    if (existing && existing.readyState === WebSocket.OPEN) {
      return existing;
    }
    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      return null;
    }
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/api/voice/realtime/ws`;
    return new Promise<WebSocket | null>((resolve) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve(null);
        }
      }, 2500);
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        liveWsRef.current = ws;
        resolve(ws);
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      };
    });
  }, []);

  const runLiveWsTurn = useCallback(
    async (
      payload: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<boolean> => {
      if (!liveModeRef.current || !speakEnabled) {
        return false;
      }
      const ws = await ensureLiveWs();
      if (!ws || ws.readyState !== WebSocket.OPEN || signal.aborted) {
        return false;
      }

      return new Promise<boolean>((resolve) => {
        let settled = false;
        let receivedResult = false;
        let lastReplyText = "";
        let startedPlayback = false;
        let mseFailed = false;
        let playbackStart: Promise<void> | undefined;
        let appendedCount = 0;
        const collectedChunks: BlobPart[] = [];
        let mediaSource: MediaSource | null = null;
        let sourceBuffer: SourceBuffer | null = null;
        let sourceOpenPromise: Promise<void> | null = null;
        let appendQueue: Promise<void> = Promise.resolve();
        let activeAudio: HTMLAudioElement | null = null;

        const finishAll = (ok: boolean) => {
          if (settled) return;
          settled = true;
          ws.removeEventListener("message", onMessage);
          ws.removeEventListener("close", onClose);
          ws.removeEventListener("error", onSocketError);
          signal.removeEventListener("abort", onAbort);
          resolve(ok);
        };

        const finishPlayback = () => {
          stopBargeInMonitor();
          stopEnergyLoop();
          if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
          }
          audioElRef.current = null;
          if (
            !cancelledRef.current &&
            (shouldResumeListenRef.current || inLiveCallRef.current) &&
            liveModeRef.current
          ) {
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

        const supportsMse =
          typeof MediaSource !== "undefined" &&
          MediaSource.isTypeSupported("audio/mpeg");

        const initMseIfNeeded = () => {
          if (!supportsMse || mseFailed || mediaSource) return;
          try {
            const ms = new MediaSource();
            mediaSource = ms;
            const url = URL.createObjectURL(ms);
            objectUrlRef.current = url;
            const audio = new Audio(url);
            activeAudio = audio;
            audioElRef.current = audio;
            audio.onplaying = () => {
              if (audioElRef.current !== audio) return;
              audio.onplaying = null;
              setVState("speaking");
              startEnergyTick();
              void startBargeInMonitor();
            };
            audio.onended = finishPlayback;
            audio.onerror = () => {
              mseFailed = true;
            };
            sourceOpenPromise = new Promise<void>((resOpen) => {
              ms.addEventListener(
                "sourceopen",
                () => {
                  try {
                    sourceBuffer = ms.addSourceBuffer("audio/mpeg");
                  } catch {
                    mseFailed = true;
                  }
                  resOpen();
                },
                { once: true },
              );
              ms.addEventListener(
                "error",
                () => {
                  mseFailed = true;
                  resOpen();
                },
                { once: true },
              );
            });
          } catch {
            mseFailed = true;
          }
        };

        const enqueueMseChunk = (bytes: Uint8Array) => {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          collectedChunks.push(copy.buffer);
          initMseIfNeeded();
          appendQueue = appendQueue.then(async () => {
            if (sourceOpenPromise) {
              await sourceOpenPromise;
            }
            if (settled || mseFailed || !mediaSource || !sourceBuffer) {
              return;
            }
            const sb = sourceBuffer;
            await new Promise<void>((res) => {
              const done = () => {
                sb.removeEventListener("updateend", done);
                sb.removeEventListener("error", fail);
                res();
              };
              const fail = () => {
                sb.removeEventListener("updateend", done);
                sb.removeEventListener("error", fail);
                mseFailed = true;
                res();
              };
              sb.addEventListener("updateend", done, { once: true });
              sb.addEventListener("error", fail, { once: true });
              try {
                sb.appendBuffer(copy.buffer);
                appendedCount += 1;
              } catch {
                mseFailed = true;
                done();
              }
            });
            if (
              !settled &&
              !startedPlayback &&
              activeAudio &&
              activeAudio === audioElRef.current &&
              !mseFailed
            ) {
              startedPlayback = true;
              // Keep appending while the decoder waits for enough MP3 frames.
              playbackStart = activeAudio.play().catch(() => {
                mseFailed = true;
              });
            }
          });
        };

        const onAbort = () => {
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "cancel" }));
            }
          } catch {
            // ignore
          }
          finishAll(true);
        };

        // Once sent, a missing acknowledgement cannot prove the tool didn't run.
        const onClose = () => {
          if (liveWsRef.current === ws) liveWsRef.current = null;
          if (!signal.aborted && !cancelledRef.current) {
            if (!receivedResult) {
              setError(
                "Connection lost. Check chat for the result before trying again.",
              );
            }
            if (!startedPlayback) setVState("idle");
          }
          finishAll(true);
        };

        const onSocketError = onClose;

        const onMessage = (ev: MessageEvent) => {
          if (cancelledRef.current || signal.aborted) {
            finishAll(true);
            return;
          }
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          } catch {
            return;
          }
          const mType = String(msg.type ?? "");
          if (mType === "transcript") {
            const txt = String(msg.text ?? "").trim();
            if (txt) setLastTranscript(txt);
            return;
          }
          if (mType === "turn_result") {
            receivedResult = true;
            const tr = msg as unknown as VoiceTurnResult & {
              needsClarification?: boolean;
            };
            lastReplyText = String(tr.reply ?? "");
            if (tr.transcript) setLastTranscript(tr.transcript);
            onTurnResultRef.current?.(tr);
            shouldResumeListenRef.current = Boolean(
              liveModeRef.current || tr.needsClarification,
            );
            return;
          }
          if (mType === "meta") {
            if (typeof msg.provider === "string" && msg.provider) {
              setVoiceEngineLabel(msg.provider);
            }
            return;
          }
          if (mType === "audio" && typeof msg.chunkBase64 === "string") {
            if (typeof msg.provider === "string" && msg.provider) {
              setVoiceEngineLabel(msg.provider);
            }
            const bytes = decodeBase64Bytes(msg.chunkBase64);
            enqueueMseChunk(bytes);
            return;
          }
          if (mType === "flush") {
            void appendQueue.then(async () => {
              if (
                settled ||
                (activeAudio && audioElRef.current !== activeAudio)
              ) {
                return;
              }
              if (
                !mseFailed &&
                appendedCount > 0 &&
                playbackStart &&
                mediaSource?.readyState === "open"
              ) {
                try {
                  mediaSource.endOfStream();
                  await playbackStart;
                } catch {
                  mseFailed = true;
                }
                if (settled || audioElRef.current !== activeAudio) return;
                if (!mseFailed) {
                  finishAll(true);
                  return;
                }
              }
              if (activeAudio) {
                activeAudio.pause();
                activeAudio = null;
              }
              if (objectUrlRef.current) {
                URL.revokeObjectURL(objectUrlRef.current);
                objectUrlRef.current = null;
              }
              audioElRef.current = null;
              if (collectedChunks.length > 0) {
                const blobUrl = URL.createObjectURL(
                  new Blob(collectedChunks, { type: "audio/mpeg" }),
                );
                objectUrlRef.current = blobUrl;
                const audio = new Audio(blobUrl);
                audioElRef.current = audio;
                setVState("speaking");
                startEnergyTick();
                audio.onended = finishPlayback;
                audio.onerror = finishPlayback;
                try {
                  await audio.play();
                  void startBargeInMonitor();
                  finishAll(true);
                  return;
                } catch {
                  // Fall through to stream/client TTS fallback
                }
              }
              if (lastReplyText && speakEnabled) {
                await streamSpeechPlayback(lastReplyText, signal);
              } else {
                finishPlayback();
              }
              finishAll(true);
            });
            return;
          }
          if (mType === "cancelled") {
            finishAll(true);
            return;
          }
          if (mType === "error") {
            const detail = String(msg.detail ?? "Live voice error");
            if (!receivedResult) {
              setError(detail);
              // A server error after dispatch may follow a successful tool call.
              // Do not replay the entire command via HTTP.
              setVState("idle");
              finishAll(true);
            } else {
              // Never replay a reply after receiving partial audio.
              if (collectedChunks.length > 0) {
                setError(
                  "Voice playback was interrupted. The text reply is available in chat.",
                );
                finishPlayback();
                finishAll(true);
                return;
              }
              // Turn succeeded but TTS failed before audio; fall back to HTTP TTS.
              const fallbackReply =
                typeof msg.reply === "string" && msg.reply
                  ? msg.reply
                  : lastReplyText;
              if (fallbackReply && speakEnabled) {
                void streamSpeechPlayback(fallbackReply, signal);
              } else {
                finishPlayback();
              }
              finishAll(true);
            }
          }
        };

        ws.addEventListener("message", onMessage);
        ws.addEventListener("close", onClose);
        ws.addEventListener("error", onSocketError);
        signal.addEventListener("abort", onAbort, { once: true });

        try {
          ws.send(JSON.stringify(payload));
        } catch {
          finishAll(false);
        }
      });
    },
    [
      ensureLiveWs,
      setVState,
      speakEnabled,
      startBargeInMonitor,
      stopBargeInMonitor,
      stopEnergyLoop,
      streamSpeechPlayback,
    ],
  );

  const executeTextTurn = useCallback(
    async (transcript: string, explicitTurnId?: string) => {
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      const turnId = explicitTurnId || createTurnId();
      setVState("thinking");
      setError(null);
      try {
        const handledByWs = await runLiveWsTurn(
          {
            type: "text_turn",
            turnId,
            transcript,
            saveMessages: true,
            agentId,
            sessionId: sessionId ?? undefined,
            providerOverride,
            modelOverride,
            speakReply: speakEnabled,
          },
          ctrl.signal,
        );
        if (handledByWs) {
          return;
        }
        const res = await fetch("/api/jarvis/turn", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": turnId,
          },
          body: JSON.stringify({
            turnId,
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
        if (lastAudioBlobRef.current) {
          setCanRetryAudio(true);
        }
        if (inLiveCallRef.current && liveModeRef.current) {
          window.setTimeout(() => {
            if (inLiveCallRef.current && !cancelledRef.current) {
              void startListeningRef.current?.();
            }
          }, 300);
        } else {
          setVState("idle");
        }
      }
    },
    [
      agentId,
      modelOverride,
      providerOverride,
      runLiveWsTurn,
      sessionId,
      setVState,
      speakEnabled,
      streamSpeechPlayback,
    ],
  );

  const executeAudioBlob = useCallback(
    async (blob: Blob, explicitTurnId?: string) => {
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      const turnId = explicitTurnId || createTurnId();
      lastAudioBlobRef.current = blob;
      lastAudioTurnIdRef.current = turnId;
      setCanRetryAudio(false);
      setVState("thinking");
      setError(null);
      try {
        const filename = blob.type.includes("mp4")
          ? "voice.mp4"
          : blob.type.includes("ogg")
            ? "voice.ogg"
            : "voice.webm";
        const lang = sttIso6391(speechLocaleRef.current);
        if (liveModeRef.current && speakEnabled) {
          const audioBase64 = await blobToBase64(blob);
          const handledByWs = await runLiveWsTurn(
            {
              type: "audio_turn",
              turnId,
              audioBase64,
              filename,
              contentType: blob.type || "audio/webm",
              agentId,
              sessionId: sessionId ?? undefined,
              providerOverride,
              modelOverride,
              language: lang,
              speakReply: true,
              saveMessages: true,
            },
            ctrl.signal,
          );
          if (handledByWs) {
            lastAudioBlobRef.current = null;
            lastAudioTurnIdRef.current = null;
            return;
          }
        }
        const form = new FormData();
        form.append("file", blob, filename);
        form.append("agentId", agentId);
        form.append("turnId", turnId);
        if (sessionId) form.append("sessionId", sessionId);
        if (providerOverride) form.append("providerOverride", providerOverride);
        if (modelOverride) form.append("modelOverride", modelOverride);
        // Stream TTS via /api/voice/stream once reply text returns instead of waiting for full MP3 base64
        form.append("speakReply", "false");
        if (lang) form.append("language", lang);

        const res = await fetch("/api/jarvis/voice/audio-turn", {
          method: "POST",
          headers: { "X-Idempotency-Key": turnId },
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
        lastAudioBlobRef.current = null;
        lastAudioTurnIdRef.current = null;
        setCanRetryAudio(false);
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
        if (lastAudioBlobRef.current) {
          setCanRetryAudio(true);
        }
        if (inLiveCallRef.current && liveModeRef.current) {
          window.setTimeout(() => {
            if (inLiveCallRef.current && !cancelledRef.current) {
              void startListeningRef.current?.();
            }
          }, 300);
        } else {
          setVState("idle");
        }
      }
    },
    [
      agentId,
      modelOverride,
      playAudioBase64,
      providerOverride,
      runLiveWsTurn,
      sessionId,
      setVState,
      speakEnabled,
      streamSpeechPlayback,
    ],
  );

  const finishListeningCapture = useCallback(
    (endpointReason?: LiveEndpointReason) => {
      if (voiceStateRef.current !== "listening") return;
      if (endpointReason) {
        setLastEndpointReason(endpointReason);
      }
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== "inactive") {
        rec.stop();
      } else {
        releaseMic();
        setError("No audio recording in progress.");
        setVState("idle");
      }
    },
    [releaseMic, setVState],
  );

  const stopListeningAndSend = useCallback(() => {
    finishListeningCapture("send-now");
  }, [finishListeningCapture]);

  const startListening = useCallback(async () => {
    window.dispatchEvent(new Event("jarvis:pause-music"));
    stopPlayback();
    setError(null);
    setCaptionStatus(null);
    setUsingServerTranscription(false);
    setLastEndpointReason(null);
    speechRestartRef.current.prepareStart();
    speechRestartRef.current.resetAttempts();
    setInterimTranscript("");
    transcriptAccRef.current = "";
    finalTranscriptRef.current = "";
    finalConfidenceRef.current = 0;
    autoSendingRef.current = false;
    cancelledRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices) {
      setError("Microphone API is unavailable in this browser.");
      return;
    }

    try {
      const existingStream = mediaStreamRef.current;
      const existingPipe = dspPipelineRef.current;
      const hasActiveMic = Boolean(
        inLiveCallRef.current &&
        liveModeRef.current &&
        existingStream &&
        existingPipe &&
        existingStream.getAudioTracks().some((t) => t.readyState === "live"),
      );

      let pipeline: CleanedAudioPipeline;
      if (hasActiveMic && existingPipe) {
        pipeline = existingPipe;
        if (pipeline.context.state === "suspended") {
          void pipeline.context.resume().catch(() => {});
        }
        pauseDetectorRef.current = new SmartPauseDetector(
          buildPauseDetectorOptions(),
        );
        pauseDetectorRef.current.resetTurn(
          typeof performance !== "undefined" ? performance.now() : 0,
        );
        setPausePhase("listening");
      } else {
        const rawStream = await requestCleanMicStream({
          autoGainControl: liveCallRef.current.micAutoGainControl,
        });
        for (const track of rawStream.getAudioTracks()) {
          track.onended = () => {
            if (mediaStreamRef.current === rawStream && !cancelledRef.current) {
              releaseMic();
              setVState("idle");
              setError("Microphone disconnected — tap mic to reconnect.");
            }
          };
        }
        mediaStreamRef.current = rawStream;
        pipeline = createNoiseCleanedAudioPipeline(rawStream);
        if (pipeline.context.state === "suspended") {
          await pipeline.context.resume().catch(() => {});
        }
        dspPipelineRef.current = pipeline;
        pauseDetectorRef.current = new SmartPauseDetector(
          buildPauseDetectorOptions(),
        );
        pauseDetectorRef.current.reset(
          typeof performance !== "undefined" ? performance.now() : 0,
        );
        setPausePhase("calibrating");
        if (liveModeRef.current) {
          inLiveCallRef.current = true;
          void ensureLiveWs();
        }
      }

      setVState("listening");

      let lastPhase: PausePhase = hasActiveMic ? "listening" : "calibrating";
      if (vadTimerRef.current !== null) {
        window.clearInterval(vadTimerRef.current);
      }
      vadTimerRef.current = window.setInterval(() => {
        if (voiceStateRef.current !== "listening") {
          if (vadTimerRef.current !== null) {
            window.clearInterval(vadTimerRef.current);
            vadTimerRef.current = null;
          }
          return;
        }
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
          finishListeningCapture(snap.commitReason ?? undefined);
        }
      }, 40);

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

      const attachSpeechRecognition = () => {
        if (!SR) {
          setUsingServerTranscription(true);
          setCaptionStatus("unavailable");
          return;
        }
        try {
          const sr = new SR();
          sr.continuous = true;
          sr.interimResults = true;
          sr.lang = browserRecognitionBcp47(speechLocaleRef.current);
          sr.onresult = (ev: SpeechRecEventLike) => {
            if (speechRecRef.current !== sr) return;
            speechRestartRef.current.onSuccessfulResult();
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
                trimmed,
              );
            }
            transcriptAccRef.current = trimmed;
            if (allFinal && finalText.trim()) {
              finalTranscriptRef.current = finalText.trim();
              finalConfidenceRef.current =
                confCount === ev.results.length && confCount > 0
                  ? confSum / confCount
                  : 0;
            } else {
              finalConfidenceRef.current = 0;
            }
            setInterimTranscript(trimmed);
            if (!speechRestartRef.current.captionsDegraded) {
              setUsingServerTranscription(false);
            }
          };
          sr.onerror = (ev: { error?: string }) => {
            const msg = speechRestartRef.current.onError(ev.error);
            if (msg) {
              setCaptionStatus(msg);
            }
            if (speechRestartRef.current.captionsDegraded) {
              setUsingServerTranscription(true);
            }
          };
          sr.onend = () => {
            if (speechRecRef.current !== sr) return;
            speechRecRef.current = null;
            const decision = speechRestartRef.current.onEnd(
              voiceStateRef.current === "listening" && !cancelledRef.current,
            );
            if (decision.captionsDegraded) {
              setUsingServerTranscription(true);
            }
            if (!decision.shouldRestart) return;
            clearSpeechRestartTimer();
            speechRestartTimerRef.current = window.setTimeout(() => {
              speechRestartTimerRef.current = null;
              if (
                voiceStateRef.current !== "listening" ||
                cancelledRef.current
              ) {
                return;
              }
              attachSpeechRecognition();
            }, decision.delayMs);
          };
          sr.start();
          speechRecRef.current = sr;
        } catch {
          setUsingServerTranscription(true);
          setCaptionStatus("unavailable");
        }
      };

      attachSpeechRecognition();

      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(
        pipeline.cleanedStream,
        mimeType ? { mimeType } : undefined,
      );
      const chunks: Blob[] = [];
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        if (cancelledRef.current || mediaRecorderRef.current !== recorder) {
          return;
        }
        const browserFinal = finalTranscriptRef.current.trim();
        const canUseBrowserFinal = reliableBrowserFinal(
          speechLocaleRef.current,
          browserFinal,
          transcriptAccRef.current.trim(),
          finalConfidenceRef.current,
        );
        if (inLiveCallRef.current && liveModeRef.current) {
          stopUtteranceCapture();
        } else {
          releaseMic();
        }
        if (canUseBrowserFinal) {
          setUsingServerTranscription(false);
          lastAudioBlobRef.current = null;
          lastAudioTurnIdRef.current = null;
          setCanRetryAudio(false);
          void executeTextTurn(browserFinal);
          return;
        }

        const blob = new Blob(chunks, {
          type:
            chunks[0]?.type || recorder.mimeType || mimeType || "audio/webm",
        });
        if (blob.size > 256) {
          setUsingServerTranscription(true);
          void executeAudioBlob(blob);
        } else if (inLiveCallRef.current && liveModeRef.current) {
          void startListeningRef.current?.();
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
    ensureLiveWs,
    executeAudioBlob,
    executeTextTurn,
    releaseMic,
    setVState,
    buildPauseDetectorOptions,
    clearSpeechRestartTimer,
    finishListeningCapture,
    stopPlayback,
    stopUtteranceCapture,
  ]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const retryLastAudio = useCallback(() => {
    const blob = lastAudioBlobRef.current;
    if (!blob) return;
    void executeAudioBlob(blob, lastAudioTurnIdRef.current ?? undefined);
  }, [executeAudioBlob]);

  const editAndResendTranscript = useCallback(
    (edited: string) => {
      const trimmed = edited.trim();
      if (!trimmed) return;
      setLastTranscript(trimmed);
      void executeTextTurn(trimmed);
    },
    [executeTextTurn],
  );

  const stopLocal = useCallback(() => {
    cancelledRef.current = true;
    shouldResumeListenRef.current = false;
    autoSendingRef.current = false;
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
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
  }, [releaseMic, setVState, stopPlayback]);

  const stopAll = useCallback(() => {
    const wasThinking = voiceStateRef.current === "thinking";
    stopLocal();
    if (wasThinking) {
      void fetch("/api/jarvis/runs/cancel-active", { method: "POST" }).catch(
        () => {},
      );
    }
  }, [stopLocal]);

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
    stopLocal,
    speakText,
    captionStatus,
    usingServerTranscription,
    autoSendCapMs,
    lastEndpointReason,
    canRetryAudio,
    retryLastAudio,
    editAndResendTranscript,
  };
}
