/**
 * @file voice-orb.tsx
 * @description Particle voice orb control for admin Center and Brain.
 *              Captures microphone audio via MediaRecorder + AnalyserNode silence gate (~700ms),
 *              streams ElevenLabs pcm_24000 chunks into AudioContext (or plays Edge MP3 fallback),
 *              supports instant interrupt, replays the previous spoken reply via the "Past" chip,
 *              and reads/writes voice preferences via /api/jarvis/voices.
 *
 * @responsibilities
 * - Render the shared particle sphere (no GLTF load) colored with --color-arc and --color-gold.
 * - Drive particle energy and spin from mic input or playback amplitude via AnalyserNode.
 * - Manage listening, thinking/running-tools, speaking, and interrupt transitions cleanly.
 * - Notify parent chat container of user transcript, assistant reply, proposals, and mutatedDomains.
 *
 * @dependencies
 * - three: Lightweight WebGLRenderer + PerspectiveCamera
 * - src/components/admin/brain/particle-sphere.ts: Shared point-cloud sphere
 * - src/lib/reduced-motion.ts: Reduced motion guard
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/app/api/jarvis/voices/route.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { Mic, RotateCcw, Square, Volume2 } from "lucide-react";
import { createParticleSphereField } from "@/components/admin/brain/particle-sphere";
import { cn } from "@/lib/cn";
import { prefersReducedMotion } from "@/lib/reduced-motion";
import type { MutatedDomain } from "@/server/jarvis/proposal-repository";
import type { VoiceOption } from "@/server/jarvis/voice-service";
import type {
  JarvisSettingsRecord,
  VoiceProvider,
} from "@/server/jarvis/voice-settings-repository";

export type VoiceOrbPhase = "idle" | "listening" | "thinking" | "speaking";

export interface VoiceTurnCompletedPayload {
  userTranscript: string;
  assistantReply: string;
  assistantMessageId: string;
  mutatedDomains: MutatedDomain[];
  hasProposals: boolean;
  voiceProvider: string;
}

interface VoiceOrbProps {
  onVoiceTurnComplete?: (payload: VoiceTurnCompletedPayload) => void;
  latestAssistantReply?: string;
  compact?: boolean;
  className?: string;
}

type CachedPlaybackAudio =
  | { format: "pcm_24000"; samples: Float32Array }
  | { format: "mp3"; arrayBuffer: ArrayBuffer };

const SILENCE_DURATION_MS = 700;
const SPEECH_RMS_THRESHOLD = 0.02;

function getPhaseLabel(phase: VoiceOrbPhase): string {
  switch (phase) {
    case "listening":
      return "Listening";
    case "thinking":
      return "Thinking / Running Tools";
    case "speaking":
      return "Speaking";
    default:
      return "tap to hear today";
  }
}

export function VoiceOrb({
  onVoiceTurnComplete,
  latestAssistantReply,
  compact = false,
  className,
}: VoiceOrbProps) {
  const [phase, setPhase] = useState<VoiceOrbPhase>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [settings, setSettings] = useState<JarvisSettingsRecord>({
    id: "default",
    activeVoiceProvider: "edge",
    elevenLabsVoiceId: null,
    voiceCallAutoSend: true,
  });
  const [hasCachedReplay, setHasCachedReplay] = useState(false);

  const canvasMountRef = useRef<HTMLDivElement>(null);
  const amplitudeRef = useRef(0);
  const pointerRef = useRef({ x: 0, y: 0 });
  const phaseRef = useRef<VoiceOrbPhase>("idle");

  const abortControllerRef = useRef<AbortController | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const cachedReplayRef = useRef<CachedPlaybackAudio | null>(null);
  const autoSendRef = useRef(true);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    autoSendRef.current = settings.voiceCallAutoSend;
  }, [settings.voiceCallAutoSend]);

  // Fetch available voices + persisted JarvisSettings
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/jarvis/voices", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            voices?: VoiceOption[];
            settings?: JarvisSettingsRecord;
          } | null,
        ) => {
          if (!data) return;
          if (Array.isArray(data.voices)) setVoices(data.voices);
          if (data.settings) setSettings(data.settings);
        },
      )
      .catch(() => {
        // Silent ignore on abort
      });

    return () => controller.abort();
  }, []);

  // Mount Three.js particle orb canvas (shared point cloud, zero GLTF fetch)
  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return;
    }

    const size = compact ? 92 : 120;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size, size);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 20);
    camera.position.set(0, 0, 3.15);

    const field = createParticleSphereField({
      count: compact ? 1600 : 2200,
      radius: 1,
      basePointSize: compact ? 0.055 : 0.048,
    });
    scene.add(field.points);

    const reducedMotion = prefersReducedMotion();
    const clock = new THREE.Clock();
    let rafId = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();
      const baseAmp =
        phaseRef.current === "thinking"
          ? 0.35 + Math.sin(elapsed * 4.2) * 0.15
          : amplitudeRef.current;
      field.update(elapsed, {
        amplitude: baseAmp,
        pointerX: pointerRef.current.x,
        pointerY: pointerRef.current.y,
        reducedMotion,
      });
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      field.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [compact]);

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
    amplitudeRef.current = 0;
  }, []);

  const stopMicCapture = useCallback(() => {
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
  }, []);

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
          amplitudeRef.current = 0;
          return;
        }
        analyser.getByteTimeDomainData(bins);
        let sumSq = 0;
        for (let i = 0; i < bins.length; i++) {
          const centered = (bins[i]! - 128) / 128;
          sumSq += centered * centered;
        }
        amplitudeRef.current = Math.min(
          1,
          Math.sqrt(sumSq / bins.length) * 3.5,
        );
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [],
  );

  const playCachedAudio = useCallback(
    async (cached: CachedPlaybackAudio) => {
      stopPlayback();
      const ctx = await ensureAudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(ctx.destination);

      setPhase("speaking");
      phaseRef.current = "speaking";

      let buffer: AudioBuffer;
      if (cached.format === "pcm_24000") {
        buffer = ctx.createBuffer(1, cached.samples.length, 24000);
        buffer.getChannelData(0).set(cached.samples);
      } else {
        buffer = await ctx.decodeAudioData(cached.arrayBuffer.slice(0));
      }

      await new Promise<void>((resolve) => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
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
            amplitudeRef.current = 0;
            setPhase("idle");
          }
          resolve();
        };
        source.start();
      });
    },
    [ensureAudioContext, monitorOutputAnalyser, stopPlayback],
  );

  const playResponseAudio = useCallback(
    async (res: Response, format: string) => {
      const ctx = await ensureAudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(ctx.destination);

      setPhase("speaking");
      phaseRef.current = "speaking";

      if (format === "pcm_24000" && res.body) {
        const reader = res.body.getReader();
        let leftoverByte: number | null = null;
        let nextStartTime = ctx.currentTime + 0.02;
        const sampleChunks: Float32Array[] = [];
        let lastSource: AudioBufferSourceNode | null = null;

        monitorOutputAnalyser(
          analyser,
          () =>
            phaseRef.current === "speaking" &&
            activeSourcesRef.current.size > 0,
        );

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.length === 0) continue;

          let bytes = value;
          if (leftoverByte !== null) {
            const combined = new Uint8Array(value.length + 1);
            combined[0] = leftoverByte;
            combined.set(value, 1);
            bytes = combined;
            leftoverByte = null;
          }

          if (bytes.length % 2 === 1) {
            leftoverByte = bytes[bytes.length - 1]!;
            bytes = bytes.subarray(0, bytes.length - 1);
          }

          if (bytes.length < 2) continue;

          const sampleCount = bytes.length / 2;
          const floatSamples = new Float32Array(sampleCount);
          const view = new DataView(
            bytes.buffer,
            bytes.byteOffset,
            bytes.byteLength,
          );
          for (let i = 0; i < sampleCount; i++) {
            floatSamples[i] = view.getInt16(i * 2, true) / 32768;
          }
          sampleChunks.push(floatSamples);

          const audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
          audioBuffer.getChannelData(0).set(floatSamples);

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(analyser);
          activeSourcesRef.current.add(source);
          lastSource = source;

          const startAt = Math.max(ctx.currentTime + 0.01, nextStartTime);
          source.start(startAt);
          nextStartTime = startAt + audioBuffer.duration;

          source.onended = () => {
            activeSourcesRef.current.delete(source);
            if (
              activeSourcesRef.current.size === 0 &&
              phaseRef.current === "speaking"
            ) {
              amplitudeRef.current = 0;
              setPhase("idle");
            }
          };
        }

        const totalLen = sampleChunks.reduce((s, c) => s + c.length, 0);
        if (totalLen > 0) {
          const merged = new Float32Array(totalLen);
          let offset = 0;
          for (const chunk of sampleChunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
          }
          cachedReplayRef.current = { format: "pcm_24000", samples: merged };
          setHasCachedReplay(true);
        }

        if (!lastSource) {
          setPhase("idle");
        }
        return;
      }

      // Edge MP3 buffer fallback
      const arrayBuf = await res.arrayBuffer();
      cachedReplayRef.current = {
        format: "mp3",
        arrayBuffer: arrayBuf.slice(0),
      };
      setHasCachedReplay(true);

      const audioBuffer = await ctx.decodeAudioData(arrayBuf);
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
          amplitudeRef.current = 0;
          setPhase("idle");
          resolve();
        };
        source.start();
      });
    },
    [ensureAudioContext, monitorOutputAnalyser],
  );

  const sendRecordedTurn = useCallback(
    async (audioBlob: Blob) => {
      if (audioBlob.size === 0) {
        setPhase("idle");
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setPhase("thinking");
      setErrorMessage(null);

      try {
        const formData = new FormData();
        formData.append("audio", audioBlob, "voice-turn.webm");

        const res = await fetch("/api/jarvis/voice-turn", {
          method: "POST",
          credentials: "include",
          body: formData,
          signal: controller.signal,
        });

        if (!res.ok) {
          const errPayload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            errPayload?.error || `Voice turn failed (${res.status})`,
          );
        }

        const rawUser = res.headers.get("X-Jarvis-User-Transcript");
        const rawReply = res.headers.get("X-Jarvis-Assistant-Reply");
        const assistantMessageId =
          res.headers.get("X-Jarvis-Assistant-Message-Id") ||
          `voice_${Date.now()}`;
        const rawMutated = res.headers.get("X-Jarvis-Mutated-Domains");
        const hasProposals =
          res.headers.get("X-Jarvis-Has-Proposals") === "true";
        const voiceProvider =
          res.headers.get("X-Jarvis-Voice-Provider") || "edge";
        const audioFormat = res.headers.get("X-Jarvis-Audio-Format") || "mp3";

        const userTranscript = rawUser ? decodeURIComponent(rawUser) : "";
        const assistantReply = rawReply ? decodeURIComponent(rawReply) : "";
        let mutatedDomains: MutatedDomain[] = [];
        try {
          if (rawMutated) {
            mutatedDomains = JSON.parse(rawMutated) as MutatedDomain[];
          }
        } catch {
          mutatedDomains = [];
        }

        if (userTranscript || assistantReply) {
          onVoiceTurnComplete?.({
            userTranscript,
            assistantReply,
            assistantMessageId,
            mutatedDomains,
            hasProposals,
            voiceProvider,
          });
        }

        await playResponseAudio(res, audioFormat);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setPhase("idle");
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Voice turn failed.",
        );
        setPhase("idle");
      } finally {
        abortControllerRef.current = null;
      }
    },
    [onVoiceTurnComplete, playResponseAudio],
  );

  const startListeningTurn = useCallback(async () => {
    setErrorMessage(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setErrorMessage("Microphone recording is unavailable in this browser.");
      return;
    }

    try {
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
      let cancelledByUnmount = false;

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
        amplitudeRef.current = 0;
        if (!cancelledByUnmount && phaseRef.current === "listening") {
          const blob = new Blob(chunks, {
            type: mimeType || "audio/webm",
          });
          void sendRecordedTurn(blob);
        }
      };

      const ctx = await ensureAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      setPhase("listening");
      phaseRef.current = "listening";
      recorder.start(200);

      // Silence gate (~700ms after speech onset)
      const samples = new Uint8Array(analyser.fftSize);
      let heardSpeech = false;
      let silenceStartedAt: number | null = null;

      const checkSilence = () => {
        if (
          phaseRef.current !== "listening" ||
          recorder.state !== "recording"
        ) {
          return;
        }
        analyser.getByteTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) {
          const normalized = (samples[i]! - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / samples.length);
        amplitudeRef.current = Math.min(1, rms * 5);

        if (rms >= SPEECH_RMS_THRESHOLD) {
          heardSpeech = true;
          silenceStartedAt = null;
        } else if (heardSpeech && autoSendRef.current) {
          if (silenceStartedAt === null) {
            silenceStartedAt = performance.now();
          } else if (
            performance.now() - silenceStartedAt >=
            SILENCE_DURATION_MS
          ) {
            recorder.stop();
            return;
          }
        }
        requestAnimationFrame(checkSilence);
      };
      requestAnimationFrame(checkSilence);

      return () => {
        cancelledByUnmount = true;
      };
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Microphone permission denied.",
      );
      setPhase("idle");
    }
  }, [ensureAudioContext, sendRecordedTurn]);

  const handleOrbPress = () => {
    if (phase === "idle") {
      void startListeningTurn();
      return;
    }
    if (phase === "listening") {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state === "recording"
      ) {
        mediaRecorderRef.current.stop();
      } else {
        stopMicCapture();
        setPhase("idle");
      }
      return;
    }
    // Thinking or Speaking: interrupt immediately
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    stopPlayback();
    setPhase("idle");
  };

  const handlePastReplay = async () => {
    setErrorMessage(null);
    if (phase === "speaking" || phase === "thinking") {
      abortControllerRef.current?.abort();
      stopPlayback();
      setPhase("idle");
      return;
    }

    if (cachedReplayRef.current) {
      await playCachedAudio(cachedReplayRef.current);
      return;
    }

    const fallbackText = latestAssistantReply?.trim();
    if (!fallbackText) {
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setPhase("thinking");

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
      const format = res.headers.get("X-Jarvis-Audio-Format") || "mp3";
      await playResponseAudio(res, format);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setErrorMessage(err instanceof Error ? err.message : "Replay failed.");
      }
      setPhase("idle");
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleVoiceChange = async (value: string) => {
    const isEdge = value.startsWith("edge:");
    const nextProvider: VoiceProvider = isEdge ? "edge" : "elevenlabs";
    const nextVoiceId = isEdge
      ? settings.elevenLabsVoiceId
      : value.replace("elevenlabs:", "");

    setSettings((prev) => ({
      ...prev,
      activeVoiceProvider: nextProvider,
      elevenLabsVoiceId: nextVoiceId,
    }));

    try {
      const res = await fetch("/api/jarvis/voices", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeVoiceProvider: nextProvider,
          elevenLabsVoiceId: nextVoiceId,
          voiceCallAutoSend: settings.voiceCallAutoSend,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { settings?: JarvisSettingsRecord };
        if (data.settings) setSettings(data.settings);
      }
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      stopMicCapture();
      stopPlayback();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [stopMicCapture, stopPlayback]);

  const canReplayPast =
    hasCachedReplay || Boolean(latestAssistantReply?.trim());
  const selectedDropdownValue =
    settings.activeVoiceProvider === "edge"
      ? "edge:en-US-ChristopherNeural"
      : `elevenlabs:${settings.elevenLabsVoiceId || voices.find((v) => v.provider === "elevenlabs")?.id || "JBFqnCBsd6RMkjVDRZzb"}`;

  return (
    <div
      className={cn(
        "rounded-2xl border border-line bg-surface/95 backdrop-blur-md p-3 flex flex-col gap-2.5 shadow-xl",
        compact ? "w-57" : "w-full max-w-67.5",
        className,
      )}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        pointerRef.current = {
          x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
          y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1,
        };
      }}
      onPointerLeave={() => {
        pointerRef.current = { x: 0, y: 0 };
      }}
    >
      <div className="flex items-center gap-3">
        {/* Particle Orb Button with Gold Mic Ring */}
        <button
          type="button"
          onClick={handleOrbPress}
          aria-label={
            phase === "idle"
              ? "Start live voice turn"
              : phase === "listening"
                ? "Finish speaking and send voice turn"
                : "Interrupt voice response"
          }
          className={cn(
            "relative shrink-0 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-gold",
            "border-2 border-gold/60 bg-bg/90",
            phase !== "idle" &&
              "border-gold ring-2 ring-gold/40 shadow-[0_0_20px_rgba(185,154,91,0.28)]",
          )}
          style={{
            width: compact ? 92 : 120,
            height: compact ? 92 : 120,
          }}
        >
          <div
            ref={canvasMountRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full overflow-hidden flex items-center justify-center"
          />
          <span className="relative z-10 flex size-7 items-center justify-center rounded-full border border-gold/70 bg-bg/85 text-gold">
            {phase === "idle" ? (
              <Mic className="size-3.5" aria-hidden="true" />
            ) : phase === "speaking" ? (
              <Volume2 className="size-3.5 text-arc" aria-hidden="true" />
            ) : (
              <Square className="size-3 fill-current" aria-hidden="true" />
            )}
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="space-y-0.5">
            <p
              role="status"
              aria-live="polite"
              className={cn(
                "text-[11px] font-mono leading-tight",
                phase === "idle" ? "text-ink-soft" : "text-arc font-semibold",
              )}
            >
              {getPhaseLabel(phase)}
            </p>
            <p className="text-[10px] font-mono text-mute">
              {phase === "idle"
                ? "Voice orb ready"
                : phase === "listening"
                  ? "Click orb to send"
                  : "Click orb to interrupt"}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handlePastReplay}
              disabled={!canReplayPast && phase === "idle"}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-bg/70 px-2.5 py-0.5 text-[10px] font-mono text-ink-soft hover:border-gold/60 hover:text-gold disabled:opacity-40 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              Past
            </button>
          </div>
        </div>
      </div>

      {/* Voice Selector Dropdown */}
      {voices.length > 0 && (
        <div>
          <label
            htmlFor={compact ? "orb-voice-select-compact" : "orb-voice-select"}
            className="sr-only"
          >
            Select JARVIS voice
          </label>
          <select
            id={compact ? "orb-voice-select-compact" : "orb-voice-select"}
            name="orbVoice"
            value={selectedDropdownValue}
            onChange={(e) => void handleVoiceChange(e.target.value)}
            disabled={phase !== "idle"}
            className="jarvis-select w-full h-7 rounded-md border border-line bg-bg px-2 text-[10px] font-mono text-ink-body focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-60"
          >
            {voices.map((voice) => (
              <option
                key={`${voice.provider}:${voice.id}`}
                value={`${voice.provider}:${voice.id}`}
              >
                {voice.name} ({voice.provider === "elevenlabs" ? "11L" : "Edge"}
                )
              </option>
            ))}
          </select>
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="text-[10px] font-mono text-red leading-snug">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
