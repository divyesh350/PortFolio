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
    0: { transcript: string };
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
  onEnergy,
  onTurnResult,
}: UseJarvisVoiceOptions) {
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [lastTranscript, setLastTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [speakEnabled, setSpeakEnabled] = useState(autoSpeak);
  const [liveMode, setLiveMode] = useState(defaultLiveMode);
  const [bars, setBars] = useState<number[]>(() => new Array(16).fill(0.08));

  const voiceStateRef = useRef<VoiceState>("idle");
  const liveModeRef = useRef(defaultLiveMode);
  const shouldResumeListenRef = useRef(false);
  const hasSpokenRef = useRef(false);
  const lastSpeechAtRef = useRef(0);
  const autoSendingRef = useRef(false);
  const startListeningRef = useRef<(() => Promise<void>) | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const speechRecRef = useRef<SpeechRecLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const transcriptAccRef = useRef("");
  const turnAbortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const onEnergyRef = useRef(onEnergy);
  const onTurnResultRef = useRef(onTurnResult);

  useEffect(() => {
    liveModeRef.current = liveMode;
  }, [liveMode]);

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

  const stopPlayback = useCallback(() => {
    shouldResumeListenRef.current = false;
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    stopEnergyLoop();
    if (voiceStateRef.current === "speaking") {
      setVState("idle");
    }
  }, [setVState, stopEnergyLoop]);

  const releaseMic = useCallback(() => {
    if (speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    stopEnergyLoop();
  }, [stopEnergyLoop]);

  const playAudioBase64 = useCallback(
    async (b64: string, fallbackText?: string) => {
      stopPlayback();
      if (!b64) {
        if (
          fallbackText &&
          typeof window !== "undefined" &&
          "speechSynthesis" in window
        ) {
          setVState("speaking");
          const cleanSpeech = stripMarkdownForSpeech(fallbackText).slice(
            0,
            600,
          );
          const utt = new SpeechSynthesisUtterance(cleanSpeech);
          const finishUtt = () => {
            if (shouldResumeListenRef.current && liveModeRef.current) {
              shouldResumeListenRef.current = false;
              void startListeningRef.current?.();
            } else {
              setVState("idle");
            }
          };
          utt.onend = finishUtt;
          utt.onerror = () => setVState("idle");
          window.speechSynthesis.speak(utt);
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
          stopEnergyLoop();
          audioElRef.current = null;
          setVState("idle");
        };
        await audio.play();
      } catch {
        stopEnergyLoop();
        setVState("idle");
      }
    },
    [setVState, stopEnergyLoop, stopPlayback],
  );

  const speakText = useCallback(
    async (text: string) => {
      const clean = stripMarkdownForSpeech(text);
      if (!clean) return;
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      try {
        setVState("speaking");
        const res = await fetch("/api/jarvis/voice/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: clean }),
          signal: ctrl.signal,
        });
        if (cancelledRef.current) {
          setVState("idle");
          return;
        }
        if (!res.ok) {
          await playAudioBase64("", clean);
          return;
        }
        const buf = await res.arrayBuffer();
        if (cancelledRef.current) {
          setVState("idle");
          return;
        }
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 1) {
          bin += String.fromCharCode(bytes[i] ?? 0);
        }
        await playAudioBase64(btoa(bin), clean);
      } catch (err) {
        if (
          cancelledRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          setVState("idle");
          return;
        }
        setVState("idle");
      }
    },
    [playAudioBase64, setVState],
  );

  const executeTextTurn = useCallback(
    async (transcript: string) => {
      const clean = transcript.trim();
      if (!clean) {
        setVState("idle");
        return;
      }
      cancelledRef.current = false;
      turnAbortRef.current?.abort();
      const ctrl = new AbortController();
      turnAbortRef.current = ctrl;
      setVState("thinking");
      setLastTranscript(clean);
      setError(null);
      try {
        const res = await fetch("/api/jarvis/voice/turn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript: clean,
            agentId,
            sessionId: sessionId || null,
            providerOverride: providerOverride || null,
            modelOverride: modelOverride || null,
            speakReply: speakEnabled,
            saveMessages: true,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          throw new Error(`Voice turn failed (${res.status})`);
        }
        const data = (await res.json()) as VoiceTurnResult & {
          audioBase64?: string | null;
          needsClarification?: boolean;
          cancelled?: boolean;
        };
        if (cancelledRef.current || data.cancelled) {
          setVState("idle");
          return;
        }
        onTurnResultRef.current?.(data);
        shouldResumeListenRef.current = Boolean(
          liveModeRef.current || data.needsClarification,
        );
        if (speakEnabled) {
          await playAudioBase64(
            data.audioBase64 ?? "",
            stripMarkdownForSpeech(data.reply),
          );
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
        setError(err instanceof Error ? err.message : "Voice execution failed");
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
        form.append("speakReply", String(speakEnabled));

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
          const fallbackTxt = transcriptAccRef.current.trim();
          if (fallbackTxt) {
            await executeTextTurn(fallbackTxt);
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
        };
        if (cancelledRef.current || data.cancelled) {
          setVState("idle");
          return;
        }
        setLastTranscript(data.transcript);
        onTurnResultRef.current?.(data);
        shouldResumeListenRef.current = Boolean(
          liveModeRef.current || data.needsClarification,
        );
        if (speakEnabled) {
          await playAudioBase64(
            data.audioBase64 ?? "",
            stripMarkdownForSpeech(data.reply),
          );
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
      executeTextTurn,
      modelOverride,
      playAudioBase64,
      providerOverride,
      sessionId,
      setVState,
      speakEnabled,
    ],
  );

  const stopListeningAndSend = useCallback(() => {
    if (voiceStateRef.current !== "listening") return;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      const txt = transcriptAccRef.current.trim();
      releaseMic();
      if (txt) {
        void executeTextTurn(txt);
      } else {
        setVState("idle");
      }
    }
  }, [executeTextTurn, releaseMic, setVState]);

  const startListening = useCallback(async () => {
    stopPlayback();
    setError(null);
    setInterimTranscript("");
    transcriptAccRef.current = "";
    hasSpokenRef.current = false;
    lastSpeechAtRef.current = Date.now();
    autoSendingRef.current = false;
    cancelledRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices) {
      setError("Microphone API is unavailable in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      setVState("listening");

      // Web Audio energy meter for 60fps Orb / waveform reaction
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const dataArr = new Uint8Array(analyser.frequencyBinCount);

      const meterLoop = () => {
        if (voiceStateRef.current !== "listening") return;
        analyser.getByteFrequencyData(dataArr);
        let sum = 0;
        const nextBars: number[] = [];
        for (let i = 0; i < 16; i += 1) {
          const v = (dataArr[i] ?? 0) / 255;
          sum += v;
          nextBars.push(Math.max(0.08, v));
        }
        const rms = Math.min(1, (sum / 16) * 1.45);
        onEnergyRef.current?.(rms);
        setBars(nextBars);

        // Live VAD: detect speech start and auto-send after 1.35s of silence
        const now = Date.now();
        if (rms > 0.14) {
          hasSpokenRef.current = true;
          lastSpeechAtRef.current = now;
        } else if (
          liveModeRef.current &&
          hasSpokenRef.current &&
          !autoSendingRef.current &&
          now - lastSpeechAtRef.current > 1350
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
          sr.lang = "en-US";
          sr.onresult = (ev: SpeechRecEventLike) => {
            let full = "";
            for (let i = 0; i < ev.results.length; i += 1) {
              full += `${ev.results[i]?.[0]?.transcript ?? ""} `;
            }
            const trimmed = full.trim();
            if (trimmed) {
              hasSpokenRef.current = true;
              lastSpeechAtRef.current = Date.now();
            }
            transcriptAccRef.current = trimmed;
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
      const recorder = new MediaRecorder(stream);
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
        const capturedText = transcriptAccRef.current.trim();
        releaseMic();
        if (capturedText.length >= 2) {
          void executeTextTurn(capturedText);
        } else if (blob.size > 512) {
          void executeAudioBlob(blob);
        } else {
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
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [releaseMic, stopPlayback]);

  return {
    voiceState,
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
