/**
 * @file use-live-voice-call.ts
 * @description Reusable client hook powering Murf Falcon 2.1 live voice turns,
 *              Edge-TTS fallback playback, dual-track browser Web Speech + Groq Whisper STT,
 *              hysteresis RMS VAD endpoint detection, AnalyserNode volume output,
 *              and truncated-only /api/jarvis/messages/[id] reply loading.
 *
 * @responsibilities
 * - Load Murf Falcon 2.1 + Edge voice dropdown options and persist selection via /api/jarvis/voices.
 * - Run browser SpeechRecognition (`en-IN`, `maxAlternatives: 3`, interim results) alongside
 *   MediaRecorder + AnalyserNode RMS hysteresis VAD, routing passing transcripts via fast JSON
 *   and automatically rescuing uncertain/unsupported/empty turns via Groq Whisper audio upload.
 * - Stream `audio/mpeg` replies through MediaSource when supported (falling back cleanly to decodeAudioData).
 * - Read up to 1,200 chars directly from `X-Jarvis-Assistant-Reply`, fetching /api/jarvis/messages/[id]
 *   only when `X-Jarvis-Reply-Truncated: 1`.
 * - Support Mute, Interrupt, End, Past replay, interim transcript display, and timing telemetry.
 *
 * @dependencies
 * - /api/jarvis/voice-turn
 * - /api/jarvis/voices
 * - /api/jarvis/messages/[id]
 *
 * @usedBy
 * - src/components/admin/jarvis/live-call-drawer.tsx
 * - src/components/admin/jarvis/voice-orb.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ExecutionTraceStep } from "@/server/jarvis/graph/state";
import type {
  JarvisProposalRecord,
  MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import {
  createVoiceEndpointState,
  evaluateWebSpeechTranscript,
  MIN_LIVE_CALL_SPEECH_MS,
  stepVoiceEndpoint,
} from "@/server/jarvis/voice-turn-guards";
import {
  type LiveCallTurnTimingSummary,
  parseServerTimingHeader,
  summarizeLiveCallTurnTimings,
} from "@/server/jarvis/voice-timing";
import type { VoiceOption } from "@/server/jarvis/voice-service";
import type {
  JarvisSettingsRecord,
  VoiceProvider,
} from "@/server/jarvis/voice-settings-repository";

export type VoiceCallPhase =
  "idle" | "listening" | "thinking" | "speaking" | "muted";

export interface VoiceTurnCompletedPayload {
  userTranscript: string;
  assistantReply: string;
  assistantMessageId: string;
  mutatedDomains: MutatedDomain[];
  hasProposals: boolean;
  proposalsChanged: boolean;
  voiceProvider: string;
  viaVoice?: boolean;
  executionSteps?: ExecutionTraceStep[];
  createdProposal?: JarvisProposalRecord | null;
}

export interface UseLiveVoiceCallOptions {
  onVoiceTurnComplete?: (payload: VoiceTurnCompletedPayload) => void;
  onAmplitudeChange?: (level: number) => void;
  latestAssistantReply?: string;
  /** When true, reopen the mic after each JARVIS reply (Live Call drawer). */
  continuousCall?: boolean;
  /** When true, turns route into Hands-Free Commute Mock Interview Mode. */
  interviewMode?: boolean;
  /** Optional target JobApplication ID to ground mock interview questions. */
  interviewJobId?: string | null;
}

interface PlaybackTimingReport {
  firstByteAtMs: number | null;
  playStartedAtMs: number | null;
}

function mergeUint8Arrays(chunks: Uint8Array[]): ArrayBuffer {
  const totalBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
}

const POST_PLAYBACK_RESUME_MS = 450;
const DEFAULT_VOICE_ID = "Gordon";
const SPEECH_FINALIZE_GRACE_MS = 120;

interface BrowserSpeechAlternative {
  transcript: string;
  confidence: number;
}

interface BrowserSpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechAlternative | undefined;
}

interface BrowserSpeechResultEvent {
  results: {
    length: number;
    [index: number]: BrowserSpeechResult | undefined;
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: BrowserSpeechResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

interface SpeechCaptureSnapshot {
  supported: boolean;
  hadError: boolean;
  finalTranscript: string;
  interimTranscript: string;
  confidence: number;
  alternatives: string[];
  ended: boolean;
}

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function createEmptySpeechSnapshot(supported: boolean): SpeechCaptureSnapshot {
  return {
    supported,
    hadError: false,
    finalTranscript: "",
    interimTranscript: "",
    confidence: 0,
    alternatives: [],
    ended: !supported,
  };
}

export function useLiveVoiceCall({
  onVoiceTurnComplete,
  onAmplitudeChange,
  latestAssistantReply,
  continuousCall = false,
  interviewMode = false,
  interviewJobId = null,
}: UseLiveVoiceCallOptions) {
  const interviewModeRef = useRef(interviewMode);
  const interviewJobIdRef = useRef(interviewJobId);
  useEffect(() => {
    interviewModeRef.current = interviewMode;
    interviewJobIdRef.current = interviewJobId;
  }, [interviewMode, interviewJobId]);
  const [phase, setPhase] = useState<VoiceCallPhase>("idle");
  const [isMuted, setIsMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [settings, setSettings] = useState<JarvisSettingsRecord>({
    id: "default",
    activeVoiceProvider: "murf",
    activeVoiceId: DEFAULT_VOICE_ID,
    voiceCallAutoSend: true,
    modelPreferences: null,
    orchestrationMode: "auto",
    maxParallelAgents: 4,
    ragTopK: 4,
    murfMonthlyCharCap: 100000,
    reserveMurfForLiveCall: false,
    pairedEdgeVoiceId: "en-US-ChristopherNeural",
  });
  const [hasCachedReplay, setHasCachedReplay] = useState(false);
  const [lastTranscript, setLastTranscript] = useState<string>("");
  const [interimTranscript, setInterimTranscript] = useState<string>("");
  const [lastTurnTiming, setLastTurnTiming] =
    useState<LiveCallTurnTimingSummary | null>(null);

  const phaseRef = useRef<VoiceCallPhase>("idle");
  const isMutedRef = useRef(false);
  const autoSendRef = useRef(true);
  const amplitudeRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speechCaptureRef = useRef<SpeechCaptureSnapshot>(
    createEmptySpeechSnapshot(false),
  );
  const speechEndResolversRef = useRef<Array<() => void>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const activeAudioElRef = useRef<HTMLAudioElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const cachedMp3BufferRef = useRef<ArrayBuffer | null>(null);
  const amplitudeCallbackRef = useRef(onAmplitudeChange);
  const micCaptureEpochRef = useRef(0);
  const micSessionCommitRef = useRef(false);
  const pendingUploadMetaRef = useRef<{
    speechMs: number;
    manualSend: boolean;
    stoppedTalkingAtMs: number;
  } | null>(null);
  const micCommitStopRef = useRef<((manualSend: boolean) => void) | null>(null);
  const continuousCallRef = useRef(continuousCall);
  const resumeListenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const startListeningTurnRef = useRef<() => Promise<void>>(async () => {});
  const scheduleContinuousResumeRef = useRef<() => void>(() => {});

  useEffect(() => {
    amplitudeCallbackRef.current = onAmplitudeChange;
  }, [onAmplitudeChange]);

  useEffect(() => {
    continuousCallRef.current = continuousCall;
    if (!continuousCall && resumeListenTimerRef.current) {
      clearTimeout(resumeListenTimerRef.current);
      resumeListenTimerRef.current = null;
    }
  }, [continuousCall]);

  const clearResumeListenTimer = useCallback(() => {
    if (resumeListenTimerRef.current) {
      clearTimeout(resumeListenTimerRef.current);
      resumeListenTimerRef.current = null;
    }
  }, []);

  const setAmplitude = useCallback((level: number) => {
    const clamped = Math.max(0, Math.min(1, level));
    amplitudeRef.current = clamped;
    amplitudeCallbackRef.current?.(clamped);
  }, []);

  const updatePhase = useCallback(
    (next: VoiceCallPhase) => {
      phaseRef.current = next;
      setPhase(next);
      if (next === "idle" || next === "muted") {
        setAmplitude(0);
      }
    },
    [setAmplitude],
  );

  useEffect(() => {
    autoSendRef.current = settings.voiceCallAutoSend;
  }, [settings.voiceCallAutoSend]);

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/voices", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            voices?: VoiceOption[];
            settings?: JarvisSettingsRecord;
          } | null,
        ) => {
          if (!active || !data) return;
          if (Array.isArray(data.voices)) setVoices(data.voices);
          if (data.settings) setSettings(data.settings);
        },
      )
      .catch(() => {
        // Non-fatal fallback
      });
    return () => {
      active = false;
    };
  }, []);

  const stopPlayback = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    activeSourcesRef.current.clear();

    if (activeAudioElRef.current) {
      try {
        activeAudioElRef.current.pause();
        activeAudioElRef.current.removeAttribute("src");
        activeAudioElRef.current.load();
      } catch {
        // Ignore
      }
      activeAudioElRef.current = null;
    }

    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }

    setAmplitude(0);
  }, [setAmplitude]);

  const resolveSpeechEndWaiters = useCallback(() => {
    const waiters = speechEndResolversRef.current.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }, []);

  const stopSpeechCapture = useCallback(
    (abortRecognition = true) => {
      const recognition = speechRecognitionRef.current;
      if (recognition) {
        speechRecognitionRef.current = null;
        try {
          recognition.onresult = null;
          recognition.onerror = null;
          recognition.onend = null;
          if (abortRecognition) {
            recognition.abort();
          } else {
            recognition.stop();
          }
        } catch {
          // Ignore browser SpeechRecognition state errors during teardown
        }
      }
      speechCaptureRef.current.ended = true;
      resolveSpeechEndWaiters();
    },
    [resolveSpeechEndWaiters],
  );

  const stopMicCapture = useCallback(() => {
    micCaptureEpochRef.current += 1;
    micSessionCommitRef.current = false;
    pendingUploadMetaRef.current = null;
    micCommitStopRef.current = null;
    stopSpeechCapture(true);
    setInterimTranscript("");
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }, [stopSpeechCapture]);

  const ensureAudioContext = useCallback(async (): Promise<AudioContext> => {
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioContext();
    }
    if (audioCtxRef.current.state === "suspended") {
      await audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }, []);

  const monitorOutputAnalyser = useCallback(
    (analyser: AnalyserNode, shouldContinue: () => boolean) => {
      const bins = new Uint8Array(analyser.fftSize);
      const tick = () => {
        if (!shouldContinue()) {
          setAmplitude(0);
          return;
        }
        analyser.getByteTimeDomainData(bins);
        let sumSq = 0;
        for (let i = 0; i < bins.length; i++) {
          const centered = (bins[i]! - 128) / 128;
          sumSq += centered * centered;
        }
        setAmplitude(Math.sqrt(sumSq / bins.length) * 3.6);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [setAmplitude],
  );

  const playMp3Buffer = useCallback(
    async (arrayBuf: ArrayBuffer, onPlayStarted?: () => void) => {
      stopPlayback();
      const ctx = await ensureAudioContext();
      if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking") {
        return;
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(ctx.destination);

      updatePhase("speaking");
      const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
      if (phaseRef.current !== "speaking") {
        return;
      }

      await new Promise<void>((resolve) => {
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(analyser);
        activeSourcesRef.current.add(source);

        monitorOutputAnalyser(
          analyser,
          () =>
            phaseRef.current === "speaking" &&
            activeSourcesRef.current.has(source),
        );

        source.onended = () => {
          activeSourcesRef.current.delete(source);
          if (activeSourcesRef.current.size === 0) {
            updatePhase(isMutedRef.current ? "muted" : "idle");
            if (!isMutedRef.current) {
              scheduleContinuousResumeRef.current();
            }
          }
          resolve();
        };
        source.start();
        onPlayStarted?.();
      });
    },
    [ensureAudioContext, monitorOutputAnalyser, stopPlayback, updatePhase],
  );

  const streamMp3ViaMediaSource = useCallback(
    async (opts: {
      firstChunk: Uint8Array;
      reader: ReadableStreamDefaultReader<Uint8Array>;
      audioCtxPromise: Promise<AudioContext>;
      collectedChunks: Uint8Array[];
      onPlayStarted?: () => void;
    }) => {
      const {
        firstChunk,
        reader,
        audioCtxPromise,
        collectedChunks,
        onPlayStarted,
      } = opts;
      stopPlayback();
      const ctx = await audioCtxPromise;
      if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking") {
        return;
      }

      const mediaSource = new MediaSource();
      const objectUrl = URL.createObjectURL(mediaSource);
      activeObjectUrlRef.current = objectUrl;

      const audioEl = new Audio();
      audioEl.src = objectUrl;
      audioEl.setAttribute("playsinline", "true");
      activeAudioElRef.current = audioEl;

      const sourceNode = ctx.createMediaElementSource(audioEl);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      sourceNode.connect(analyser);
      analyser.connect(ctx.destination);

      updatePhase("speaking");
      monitorOutputAnalyser(
        analyser,
        () =>
          phaseRef.current === "speaking" &&
          activeAudioElRef.current === audioEl,
      );

      await new Promise<void>((resolve, reject) => {
        let playbackStarted = false;
        let playStartReported = false;

        const reportPlayStarted = () => {
          if (playStartReported) return;
          playStartReported = true;
          onPlayStarted?.();
        };

        audioEl.addEventListener("playing", reportPlayStarted, { once: true });

        const finish = () => {
          sourceNode.disconnect();
          if (activeAudioElRef.current === audioEl) {
            activeAudioElRef.current = null;
          }
          if (activeObjectUrlRef.current === objectUrl) {
            URL.revokeObjectURL(objectUrl);
            activeObjectUrlRef.current = null;
          }
          updatePhase(isMutedRef.current ? "muted" : "idle");
          if (!isMutedRef.current) {
            scheduleContinuousResumeRef.current();
          }
          resolve();
        };

        audioEl.onended = finish;
        audioEl.onerror = () => {
          sourceNode.disconnect();
          reject(new Error("Audio stream playback failed."));
        };

        mediaSource.addEventListener(
          "sourceopen",
          () => {
            let sourceBuffer: SourceBuffer;
            try {
              sourceBuffer = mediaSource.addSourceBuffer("audio/mpeg");
            } catch (err) {
              reject(err);
              return;
            }

            const waitForUpdateEnd = () =>
              new Promise<void>((sbResolve) => {
                if (!sourceBuffer.updating) {
                  sbResolve();
                  return;
                }
                const handler = () => {
                  sourceBuffer.removeEventListener("updateend", handler);
                  sbResolve();
                };
                sourceBuffer.addEventListener("updateend", handler);
              });

            (async () => {
              try {
                let pendingChunk: Uint8Array | null = firstChunk;
                while (true) {
                  let chunkToAppend = pendingChunk;
                  pendingChunk = null;

                  if (!chunkToAppend) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (!value || value.length === 0) continue;
                    chunkToAppend = value;
                    collectedChunks.push(value);
                  }

                  await waitForUpdateEnd();
                  if (mediaSource.readyState !== "open") break;

                  const chunkCopy = new Uint8Array(chunkToAppend.byteLength);
                  chunkCopy.set(chunkToAppend);
                  sourceBuffer.appendBuffer(chunkCopy.buffer);
                  await waitForUpdateEnd();

                  if (!playbackStarted) {
                    playbackStarted = true;
                    void audioEl
                      .play()
                      .then(() => {
                        reportPlayStarted();
                      })
                      .catch(() => {});
                  }
                }

                await waitForUpdateEnd();
                if (mediaSource.readyState === "open") {
                  mediaSource.endOfStream();
                }

                if (collectedChunks.length > 0) {
                  cachedMp3BufferRef.current =
                    mergeUint8Arrays(collectedChunks);
                  setHasCachedReplay(true);
                }

                if (!playbackStarted) {
                  finish();
                }
              } catch (err) {
                reject(err);
              }
            })();
          },
          { once: true },
        );
      });
    },
    [monitorOutputAnalyser, stopPlayback, updatePhase],
  );

  const playResponseAudio = useCallback(
    async (
      res: Response,
      onTiming?: (timing: PlaybackTimingReport) => void,
    ) => {
      const audioCtxPromise = ensureAudioContext();

      if (!res.body) {
        const firstByteAtMs = performance.now();
        const arrayBuf = await res.arrayBuffer();
        if (arrayBuf.byteLength === 0) {
          onTiming?.({ firstByteAtMs: null, playStartedAtMs: null });
          updatePhase(isMutedRef.current ? "muted" : "idle");
          if (!isMutedRef.current) {
            scheduleContinuousResumeRef.current();
          }
          return;
        }
        cachedMp3BufferRef.current = arrayBuf.slice(0);
        setHasCachedReplay(true);
        await playMp3Buffer(arrayBuf, () => {
          onTiming?.({ firstByteAtMs, playStartedAtMs: performance.now() });
        });
        return;
      }

      const reader = res.body.getReader();
      let firstChunk: Uint8Array | null = null;
      let firstByteAtMs: number | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          firstChunk = value;
          firstByteAtMs = performance.now();
          break;
        }
      }

      if (!firstChunk || firstByteAtMs === null) {
        onTiming?.({ firstByteAtMs: null, playStartedAtMs: null });
        updatePhase(isMutedRef.current ? "muted" : "idle");
        if (!isMutedRef.current) {
          scheduleContinuousResumeRef.current();
        }
        return;
      }

      const collectedChunks: Uint8Array[] = [firstChunk];
      let mseStarted = false;

      if (
        typeof MediaSource !== "undefined" &&
        MediaSource.isTypeSupported("audio/mpeg")
      ) {
        try {
          await streamMp3ViaMediaSource({
            firstChunk,
            reader,
            audioCtxPromise,
            collectedChunks,
            onPlayStarted: () => {
              mseStarted = true;
              onTiming?.({
                firstByteAtMs,
                playStartedAtMs: performance.now(),
              });
            },
          });
          return;
        } catch {
          // Fall back if aborted or MediaSource fails before playback starts
          if (
            mseStarted ||
            (phaseRef.current !== "speaking" && phaseRef.current !== "thinking")
          ) {
            return;
          }
        }
      }

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          collectedChunks.push(value);
        }
      }

      const arrayBuf = mergeUint8Arrays(collectedChunks);
      if (arrayBuf.byteLength === 0) {
        onTiming?.({ firstByteAtMs: null, playStartedAtMs: null });
        updatePhase(isMutedRef.current ? "muted" : "idle");
        if (!isMutedRef.current) {
          scheduleContinuousResumeRef.current();
        }
        return;
      }
      cachedMp3BufferRef.current = arrayBuf.slice(0);
      setHasCachedReplay(true);
      await playMp3Buffer(arrayBuf, () => {
        onTiming?.({ firstByteAtMs, playStartedAtMs: performance.now() });
      });
    },
    [ensureAudioContext, playMp3Buffer, streamMp3ViaMediaSource, updatePhase],
  );

  const loadPersistedAssistantReply = useCallback(
    async (messageId: string): Promise<string> => {
      try {
        const res = await fetch(
          `/api/jarvis/messages/${encodeURIComponent(messageId)}`,
          {
            credentials: "include",
            cache: "no-store",
          },
        );
        if (!res.ok) return "";
        const data = (await res.json()) as {
          message?: { content?: string };
        };
        return data.message?.content ?? "";
      } catch {
        return "";
      }
    },
    [],
  );

  const sendRecordedTurn = useCallback(
    async (
      audioBlob: Blob,
      meta: {
        speechMs: number;
        manualSend: boolean;
        stoppedTalkingAtMs: number;
        speechSnapshot: SpeechCaptureSnapshot;
      },
    ) => {
      const gateDecision = evaluateWebSpeechTranscript({
        transcript: meta.speechSnapshot.finalTranscript,
        confidence: meta.speechSnapshot.confidence,
        alternatives: meta.speechSnapshot.alternatives,
        speechSupported: meta.speechSnapshot.supported,
        hadSpeechError: meta.speechSnapshot.hadError,
      });

      if (!gateDecision.useFastPath && audioBlob.size === 0) {
        setInterimTranscript("");
        updatePhase(isMutedRef.current ? "muted" : "idle");
        if (!isMutedRef.current) {
          scheduleContinuousResumeRef.current();
        }
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      updatePhase("thinking");
      setErrorMessage(null);
      if (gateDecision.useFastPath) {
        setLastTranscript(gateDecision.normalizedTranscript);
      }
      setInterimTranscript("");

      try {
        const fetchStartedAt = performance.now();
        const vadMs = Math.max(
          0,
          Math.round(fetchStartedAt - meta.stoppedTalkingAtMs),
        );

        let res: Response;
        if (gateDecision.useFastPath) {
          res = await fetch("/api/jarvis/voice-turn", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              transcript: gateDecision.normalizedTranscript,
              alternatives: meta.speechSnapshot.alternatives,
              confidence: gateDecision.confidence,
              sttSource: "webspeech",
              vadMs,
              interviewMode: Boolean(interviewModeRef.current),
              ...(interviewJobIdRef.current
                ? { jobId: interviewJobIdRef.current }
                : {}),
            }),
            signal: controller.signal,
          });
        } else {
          const formData = new FormData();
          formData.append("audio", audioBlob, "voice-turn.webm");
          formData.append("speechMs", String(Math.round(meta.speechMs)));
          if (meta.manualSend) {
            formData.append("manualSend", "true");
          }
          if (interviewModeRef.current) {
            formData.append("interviewMode", "true");
          }
          if (interviewJobIdRef.current) {
            formData.append("jobId", interviewJobIdRef.current);
          }
          formData.append("vadMs", String(vadMs));

          res = await fetch("/api/jarvis/voice-turn", {
            method: "POST",
            credentials: "include",
            body: formData,
            signal: controller.signal,
          });
        }

        const resHeadersAt = performance.now();
        const httpTtfbMs = Math.max(
          0,
          Math.round(resHeadersAt - fetchStartedAt),
        );
        const serverTimingHeader = res.headers.get("Server-Timing");
        const parsedServerTiming = parseServerTimingHeader(serverTimingHeader);

        if (!res.ok) {
          const errPayload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            errPayload?.error || `Voice turn failed (${res.status})`,
          );
        }

        const rawUser = res.headers.get("X-Jarvis-User-Transcript");
        const rawAssistantFallback = res.headers.get(
          "X-Jarvis-Assistant-Reply",
        );
        const isReplyTruncated =
          res.headers.get("X-Jarvis-Reply-Truncated") === "1";
        const assistantMessageId =
          res.headers.get("X-Jarvis-Assistant-Message-Id") || "";
        const rawMutated = res.headers.get("X-Jarvis-Mutated-Domains");
        const hasProposals =
          res.headers.get("X-Jarvis-Has-Proposals") === "true";
        const proposalsChanged =
          res.headers.get("X-Jarvis-Proposals-Changed") === "true" ||
          hasProposals;
        const voiceProvider =
          res.headers.get("X-Jarvis-Voice-Provider") ||
          res.headers.get("X-Jarvis-TTS-Provider") ||
          "murf";
        const rawSteps = res.headers.get("X-Jarvis-Execution-Steps");
        const rawCreatedProp = res.headers.get("X-Jarvis-Created-Proposal");

        let executionSteps: ExecutionTraceStep[] | undefined;
        try {
          if (rawSteps) {
            const parsedSteps = JSON.parse(decodeURIComponent(rawSteps));
            if (Array.isArray(parsedSteps)) {
              executionSteps = parsedSteps as ExecutionTraceStep[];
            }
          }
        } catch {
          executionSteps = undefined;
        }

        let createdProposal: JarvisProposalRecord | null = null;
        try {
          if (rawCreatedProp) {
            const parsedProp = JSON.parse(decodeURIComponent(rawCreatedProp));
            if (parsedProp && typeof parsedProp === "object") {
              createdProposal = parsedProp as JarvisProposalRecord;
            }
          }
        } catch {
          createdProposal = null;
        }

        const userTranscript = rawUser
          ? decodeURIComponent(rawUser)
          : gateDecision.useFastPath
            ? gateDecision.normalizedTranscript
            : "";
        const fallbackAssistantReply = rawAssistantFallback
          ? decodeURIComponent(rawAssistantFallback)
          : "";
        if (userTranscript) {
          setLastTranscript(userTranscript);
        }

        let mutatedDomains: MutatedDomain[] = [];
        try {
          if (rawMutated) {
            mutatedDomains = JSON.parse(rawMutated) as MutatedDomain[];
          }
        } catch {
          mutatedDomains = [];
        }

        // Only query /api/jarvis/messages/[id] when X-Jarvis-Reply-Truncated: 1 (reply > 1,200 chars),
        // skipping the DB read completely for normal voice replies and eliminating after() race conditions.
        const replyFetchPromise =
          isReplyTruncated && assistantMessageId
            ? loadPersistedAssistantReply(assistantMessageId)
            : Promise.resolve("");

        let turnNotified = false;
        const notifyTurnComplete = (fetchedReply: string) => {
          if (turnNotified) return;
          turnNotified = true;
          const assistantReply = fetchedReply || fallbackAssistantReply;
          if (
            userTranscript ||
            assistantReply ||
            mutatedDomains.length > 0 ||
            proposalsChanged
          ) {
            onVoiceTurnComplete?.({
              userTranscript,
              assistantReply,
              assistantMessageId: assistantMessageId || `voice_${Date.now()}`,
              mutatedDomains,
              hasProposals,
              proposalsChanged,
              voiceProvider,
              viaVoice: true,
              ...(executionSteps ? { executionSteps } : {}),
              ...(createdProposal ? { createdProposal } : {}),
            });
          }
          if (
            typeof window !== "undefined" &&
            mutatedDomains.some(
              (d) => d === "reminders" || d === "tasks" || d === "habits",
            )
          ) {
            window.dispatchEvent(
              new CustomEvent("jarvis:notifications-updated"),
            );
          }
        };

        void replyFetchPromise.then(notifyTurnComplete);

        let turnTimingLogged = false;
        let latestTimingReport: PlaybackTimingReport = {
          firstByteAtMs: null,
          playStartedAtMs: null,
        };
        const logTurnTimings = (report: PlaybackTimingReport) => {
          if (turnTimingLogged) return;
          turnTimingLogged = true;

          const clientPlayMs =
            report.firstByteAtMs !== null && report.playStartedAtMs !== null
              ? Math.max(
                  0,
                  Math.round(report.playStartedAtMs - report.firstByteAtMs),
                )
              : null;
          const totalE2eMs =
            report.playStartedAtMs !== null
              ? Math.max(
                  0,
                  Math.round(report.playStartedAtMs - meta.stoppedTalkingAtMs),
                )
              : null;

          const summary = summarizeLiveCallTurnTimings(
            {
              vad_ms: parsedServerTiming.vad_ms?.dur ?? vadMs,
              stt_ms: parsedServerTiming.stt_ms?.dur ?? null,
              llm_ttft_ms: parsedServerTiming.llm_ttft_ms?.dur ?? null,
              llm_total_ms: parsedServerTiming.llm_total_ms?.dur ?? null,
              tts_ttfb_ms: parsedServerTiming.tts_ttfb_ms?.dur ?? null,
              client_play_ms: clientPlayMs,
            },
            {
              httpTtfbMs,
              totalE2eMs,
              voiceProvider,
              llmModel: parsedServerTiming.llm_total_ms?.desc ?? null,
              serverTimingHeader,
            },
          );

          setLastTurnTiming(summary);
          console.info(summary.message, summary.breakdown);
        };

        await Promise.allSettled([
          playResponseAudio(res, (report) => {
            latestTimingReport = report;
            if (report.playStartedAtMs !== null) {
              logTurnTimings(report);
            }
          }),
          replyFetchPromise,
        ]);

        if (!turnTimingLogged && !controller.signal.aborted) {
          logTurnTimings(latestTimingReport);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updatePhase(isMutedRef.current ? "muted" : "idle");
          if (!isMutedRef.current) {
            scheduleContinuousResumeRef.current();
          }
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Voice turn failed.",
        );
        updatePhase(isMutedRef.current ? "muted" : "idle");
        if (!isMutedRef.current) {
          scheduleContinuousResumeRef.current();
        }
      } finally {
        abortControllerRef.current = null;
      }
    },
    [
      loadPersistedAssistantReply,
      onVoiceTurnComplete,
      playResponseAudio,
      updatePhase,
    ],
  );

  const startListeningTurn = useCallback(async () => {
    clearResumeListenTimer();
    setErrorMessage(null);
    setInterimTranscript("");

    if (isMutedRef.current) {
      updatePhase("muted");
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setErrorMessage("Microphone recording is unavailable in this browser.");
      return;
    }

    try {
      stopMicCapture();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      const chunks: Blob[] = [];
      const sessionEpoch = micCaptureEpochRef.current;

      // Track 1: Parallel browser Web Speech API (en-IN, maxAlternatives: 3)
      const SpeechRecognitionCtor = getSpeechRecognitionCtor();
      speechCaptureRef.current = createEmptySpeechSnapshot(
        Boolean(SpeechRecognitionCtor),
      );
      if (SpeechRecognitionCtor) {
        try {
          const recognition = new SpeechRecognitionCtor();
          recognition.lang = "en-IN";
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.maxAlternatives = 3;

          recognition.onresult = (event) => {
            if (sessionEpoch !== micCaptureEpochRef.current) return;
            const finalSegments: string[] = [];
            const interimSegments: string[] = [];
            let latestConfidence = 0;
            let lastFinalAlternatives: string[] = [];

            for (let i = 0; i < event.results.length; i++) {
              const result = event.results[i];
              if (!result || result.length === 0) continue;
              const primaryText = (result[0]?.transcript ?? "")
                .replace(/\s+/g, " ")
                .trim();
              if (!primaryText) continue;

              if (result.isFinal) {
                const prefixSegments = [...finalSegments];
                finalSegments.push(primaryText);
                const conf = result[0]?.confidence;
                if (typeof conf === "number" && Number.isFinite(conf)) {
                  latestConfidence = conf;
                }
                const alts: string[] = [];
                for (let j = 0; j < Math.min(result.length, 3); j++) {
                  const altText = (result[j]?.transcript ?? "")
                    .replace(/\s+/g, " ")
                    .trim();
                  if (!altText) continue;
                  const fullCandidate = [...prefixSegments, altText]
                    .join(" ")
                    .replace(/\s+/g, " ")
                    .trim();
                  if (fullCandidate && !alts.includes(fullCandidate)) {
                    alts.push(fullCandidate);
                  }
                }
                lastFinalAlternatives = alts;
              } else {
                interimSegments.push(primaryText);
              }
            }

            const finalText = finalSegments
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
            const interimOnly = interimSegments
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
            const combinedDisplay = [finalText, interimOnly]
              .filter(Boolean)
              .join(" ");

            speechCaptureRef.current = {
              ...speechCaptureRef.current,
              finalTranscript: finalText,
              interimTranscript: interimOnly,
              confidence: latestConfidence,
              alternatives: lastFinalAlternatives,
            };
            setInterimTranscript(combinedDisplay);
          };

          recognition.onerror = (event) => {
            if (sessionEpoch !== micCaptureEpochRef.current) return;
            if (event.error !== "aborted") {
              speechCaptureRef.current.hadError = true;
            }
          };

          recognition.onend = () => {
            if (sessionEpoch !== micCaptureEpochRef.current) return;
            speechCaptureRef.current.ended = true;
            resolveSpeechEndWaiters();
          };

          speechRecognitionRef.current = recognition;
          recognition.start();
        } catch {
          speechCaptureRef.current.supported = false;
          speechCaptureRef.current.hadError = true;
          speechCaptureRef.current.ended = true;
        }
      }

      const waitForSpeechFinalization =
        async (): Promise<SpeechCaptureSnapshot> => {
          const snap = speechCaptureRef.current;
          if (
            !snap.supported ||
            snap.hadError ||
            snap.ended ||
            snap.finalTranscript.length >= 2 ||
            !snap.interimTranscript
          ) {
            return { ...snap };
          }
          await Promise.race([
            new Promise<void>((resolve) => {
              speechEndResolversRef.current.push(resolve);
            }),
            new Promise<void>((resolve) => {
              setTimeout(resolve, SPEECH_FINALIZE_GRACE_MS);
            }),
          ]);
          return { ...speechCaptureRef.current };
        };

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      recorder.onstop = () => {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        mediaStreamRef.current = null;
        setAmplitude(0);

        const shouldUpload =
          sessionEpoch === micCaptureEpochRef.current &&
          micSessionCommitRef.current &&
          !isMutedRef.current &&
          phaseRef.current === "listening";

        micSessionCommitRef.current = false;
        const uploadMeta = pendingUploadMetaRef.current;
        pendingUploadMetaRef.current = null;

        if (shouldUpload && uploadMeta) {
          const blob = new Blob(chunks, {
            type: mimeType || "audio/webm",
          });
          void (async () => {
            const speechSnapshot = await waitForSpeechFinalization();
            stopSpeechCapture(true);
            await sendRecordedTurn(blob, {
              ...uploadMeta,
              speechSnapshot,
            });
          })();
        } else {
          stopSpeechCapture(true);
          setInterimTranscript("");
          if (
            phaseRef.current === "listening" &&
            sessionEpoch === micCaptureEpochRef.current
          ) {
            updatePhase(isMutedRef.current ? "muted" : "idle");
            if (!isMutedRef.current) {
              scheduleContinuousResumeRef.current();
            }
          }
        }
      };

      const ctx = await ensureAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      updatePhase("listening");
      recorder.start(200);

      const samples = new Uint8Array(analyser.fftSize);
      let endpointState = createVoiceEndpointState(0);
      let simNowMs = 0;
      let lastFrameAt = performance.now();
      let lastSpeechAtMs: number | null = null;

      const commitRecordingStop = (manualSend: boolean) => {
        if (recorder.state !== "recording") return;
        if (speechRecognitionRef.current) {
          try {
            speechRecognitionRef.current.stop();
          } catch {
            // Ignore stop errors
          }
        }
        micSessionCommitRef.current = true;
        pendingUploadMetaRef.current = {
          speechMs: endpointState.accumulatedSpeechMs,
          manualSend,
          stoppedTalkingAtMs: lastSpeechAtMs ?? performance.now(),
        };
        recorder.stop();
      };

      const checkSilence = () => {
        if (
          phaseRef.current !== "listening" ||
          recorder.state !== "recording"
        ) {
          return;
        }
        const now = performance.now();
        const frameMs = Math.min(Math.max(0, now - lastFrameAt), 120);
        lastFrameAt = now;
        simNowMs += frameMs;

        analyser.getByteTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) {
          const normalized = (samples[i]! - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / samples.length);
        setAmplitude(rms * 5);

        const step = stepVoiceEndpoint(endpointState, rms, simNowMs, {
          autoSend: autoSendRef.current,
        });
        endpointState = step.state;
        if (step.state.inSpeech) {
          lastSpeechAtMs = now;
        }
        if (step.shouldCommit) {
          commitRecordingStop(false);
          return;
        }
        requestAnimationFrame(checkSilence);
      };
      requestAnimationFrame(checkSilence);
      micCommitStopRef.current = commitRecordingStop;
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Microphone permission denied.",
      );
      updatePhase("idle");
    }
  }, [
    ensureAudioContext,
    resolveSpeechEndWaiters,
    sendRecordedTurn,
    setAmplitude,
    clearResumeListenTimer,
    stopMicCapture,
    stopSpeechCapture,
    updatePhase,
  ]);

  useEffect(() => {
    startListeningTurnRef.current = startListeningTurn;
  }, [startListeningTurn]);

  useEffect(() => {
    scheduleContinuousResumeRef.current = () => {
      if (!continuousCallRef.current || isMutedRef.current) return;
      clearResumeListenTimer();
      resumeListenTimerRef.current = setTimeout(() => {
        resumeListenTimerRef.current = null;
        if (!continuousCallRef.current || isMutedRef.current) return;
        const phase = phaseRef.current;
        if (phase === "idle" || phase === "muted") {
          void startListeningTurnRef.current();
        }
      }, POST_PLAYBACK_RESUME_MS);
    };
  }, [clearResumeListenTimer]);

  const interrupt = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    stopPlayback();
    updatePhase(isMutedRef.current ? "muted" : "idle");
    if (!isMutedRef.current) {
      scheduleContinuousResumeRef.current();
    }
  }, [stopPlayback, updatePhase]);

  const toggleMute = useCallback(() => {
    if (isMutedRef.current) {
      isMutedRef.current = false;
      setIsMuted(false);
      void startListeningTurn();
      return;
    }

    isMutedRef.current = true;
    setIsMuted(true);
    stopMicCapture();
    if (phaseRef.current === "listening" || phaseRef.current === "idle") {
      updatePhase("muted");
    }
  }, [startListeningTurn, stopMicCapture, updatePhase]);

  const endCall = useCallback(() => {
    clearResumeListenTimer();
    isMutedRef.current = false;
    setIsMuted(false);
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    stopMicCapture();
    stopPlayback();
    updatePhase("idle");
  }, [clearResumeListenTimer, stopMicCapture, stopPlayback, updatePhase]);

  const triggerPrimaryAction = useCallback(() => {
    if (phaseRef.current === "idle" || phaseRef.current === "muted") {
      if (isMutedRef.current) {
        isMutedRef.current = false;
        setIsMuted(false);
      }
      void startListeningTurn();
      return;
    }
    if (phaseRef.current === "listening") {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state === "recording"
      ) {
        if (micCommitStopRef.current) {
          micCommitStopRef.current(true);
        } else {
          micSessionCommitRef.current = true;
          pendingUploadMetaRef.current = {
            speechMs: MIN_LIVE_CALL_SPEECH_MS,
            manualSend: true,
            stoppedTalkingAtMs: performance.now(),
          };
          mediaRecorderRef.current.stop();
        }
      } else {
        stopMicCapture();
        updatePhase("idle");
      }
      return;
    }
    interrupt();
  }, [interrupt, startListeningTurn, stopMicCapture, updatePhase]);

  const replayPast = useCallback(async () => {
    setErrorMessage(null);
    if (phaseRef.current === "speaking" || phaseRef.current === "thinking") {
      interrupt();
      return;
    }

    if (cachedMp3BufferRef.current) {
      await playMp3Buffer(cachedMp3BufferRef.current);
      return;
    }

    const fallbackText = latestAssistantReply?.trim();
    if (!fallbackText) {
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    updatePhase("thinking");

    try {
      const res = await fetch("/api/jarvis/voice-turn", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replayText: fallbackText }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error("Could not replay last reply.");
      }
      await playResponseAudio(res);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setErrorMessage(err instanceof Error ? err.message : "Replay failed.");
      }
      updatePhase(isMutedRef.current ? "muted" : "idle");
    } finally {
      abortControllerRef.current = null;
    }
  }, [
    interrupt,
    latestAssistantReply,
    playMp3Buffer,
    playResponseAudio,
    updatePhase,
  ]);

  const handleVoiceChange = useCallback(
    async (value: string) => {
      const isEdge = value.startsWith("edge:");
      const nextProvider: VoiceProvider = isEdge ? "edge" : "murf";
      const nextVoiceId = isEdge
        ? settings.activeVoiceId
        : value.replace("murf:", "");

      setSettings((prev) => ({
        ...prev,
        activeVoiceProvider: nextProvider,
        activeVoiceId: nextVoiceId,
      }));

      try {
        const res = await fetch("/api/jarvis/voices", {
          method: "PATCH",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activeVoiceProvider: nextProvider,
            activeVoiceId: nextVoiceId,
            voiceCallAutoSend: settings.voiceCallAutoSend,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            settings?: JarvisSettingsRecord;
          };
          if (data.settings) setSettings(data.settings);
        }
      } catch {
        // Non-fatal
      }
    },
    [settings.activeVoiceId, settings.voiceCallAutoSend],
  );

  useEffect(() => {
    return () => {
      clearResumeListenTimer();
      abortControllerRef.current?.abort();
      stopMicCapture();
      stopPlayback();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [clearResumeListenTimer, stopMicCapture, stopPlayback]);

  const selectedDropdownValue =
    settings.activeVoiceProvider === "edge"
      ? "edge:en-US-ChristopherNeural"
      : `murf:${settings.activeVoiceId || voices.find((v) => v.provider === "murf")?.id || DEFAULT_VOICE_ID}`;

  const canReplayPast =
    hasCachedReplay || Boolean(latestAssistantReply?.trim());

  return {
    phase,
    isMuted,
    errorMessage,
    voices,
    settings,
    selectedDropdownValue,
    canReplayPast,
    lastTranscript,
    interimTranscript,
    lastTurnTiming,
    amplitudeRef,
    startListeningTurn,
    triggerPrimaryAction,
    toggleMute,
    interrupt,
    endCall,
    replayPast,
    handleVoiceChange,
  };
}
