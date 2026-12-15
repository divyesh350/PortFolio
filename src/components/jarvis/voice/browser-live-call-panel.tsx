/**
 * @file browser-live-call-panel.tsx
 * @description Monochrome Browser Live Call widget with Web Audio noise suppression,
 *              adaptive SmartPauseDetector VAD, hands-free barge-in, and live AI
 *              execution feedback across Fish Audio, ElevenLabs, and Hybrid fallback.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Radio } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  SmartPauseDetector,
  createNoiseCleanedAudioPipeline,
  requestCleanMicStream,
  type CleanedAudioPipeline,
  type PausePhase,
} from "@/lib/audio-dsp";
import { voiceClient } from "@/lib/voice-client";
import type {
  RealtimeTTSConnection,
  VoiceProviderName,
} from "@/lib/voice-provider";

interface TranscriptLine {
  id: string;
  speaker: string;
  text: string;
}

interface BrowserLiveCallPanelProps {
  username?: string;
  title?: string;
  systemPrompt?: string;
}

export function BrowserLiveCallPanel({
  username = "divyesh",
  title = "Browser Live Voice Call",
  systemPrompt,
}: BrowserLiveCallPanelProps) {
  const [callState, setCallState] = useState<
    "idle" | "connecting" | "connected"
  >("idle");
  const [agentPhase, setAgentPhase] = useState<
    "listening" | "speaking" | "thinking_pause" | "executing" | "ai_speaking"
  >("listening");
  const [muted, setMuted] = useState(false);
  const [activeProvider, setActiveProvider] = useState<string>("auto");
  const [selectedProvider, setSelectedProvider] = useState<
    VoiceProviderName | "auto"
  >("auto");
  const [modeLabel, setModeLabel] = useState<string>("standby");
  const [error, setError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);

  const connRef = useRef<RealtimeTTSConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pipelineRef = useRef<CleanedAudioPipeline | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const mutedRef = useRef(false);
  const callStateRef = useRef<"idle" | "connecting" | "connected">("idle");
  const detectorRef = useRef<SmartPauseDetector>(new SmartPauseDetector());

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const stopAiPlayback = useCallback(() => {
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
    }
  }, []);

  const endCall = useCallback(() => {
    callStateRef.current = "idle";
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopAiPlayback();
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    pipelineRef.current?.close();
    pipelineRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    connRef.current?.close();
    connRef.current = null;
    setCallState("idle");
    setAgentPhase("listening");
    setModeLabel("standby");
  }, [stopAiPlayback]);

  useEffect(() => {
    return () => {
      endCall();
    };
  }, [endCall]);

  const startCall = useCallback(async () => {
    if (callStateRef.current !== "idle") return;
    callStateRef.current = "connecting";
    setCallState("connecting");
    setError(null);
    setTranscript([]);
    detectorRef.current.reset();

    try {
      const session = await voiceClient.createRecruiterSession(
        username,
        selectedProvider === "auto" ? undefined : selectedProvider,
      );
      setActiveProvider(session.provider);
      setModeLabel(session.mode);

      const conn = await voiceClient.createRealtime({
        provider: selectedProvider,
        agentId:
          session.agentId && session.agentId !== "recruiter-fallback"
            ? session.agentId
            : undefined,
        systemPrompt,
      });
      connRef.current = conn;
      setActiveProvider(conn.provider);
      setModeLabel(conn.mode);

      conn.onAudioChunk((chunk) => {
        stopAiPlayback();
        setAgentPhase("ai_speaking");
        const blob = new Blob([new Uint8Array(chunk)], { type: "audio/mpeg" });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        activeAudioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
          }
          if (callStateRef.current === "connected") {
            detectorRef.current.reset();
            setAgentPhase("listening");
          }
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          activeAudioRef.current = null;
          setAgentPhase("listening");
        };
        void audio.play().catch(() => {
          setAgentPhase("listening");
        });
      });

      conn.onTranscript?.((text) => {
        setTranscript((prev) => [
          ...prev.slice(-14),
          { id: `${Date.now()}-${prev.length}`, speaker: "Live", text },
        ]);
      });

      conn.onError?.((detail) => {
        setError(detail);
      });

      if (typeof navigator !== "undefined" && navigator.mediaDevices) {
        const rawStream = await requestCleanMicStream();
        streamRef.current = rawStream;
        const pipeline = createNoiseCleanedAudioPipeline(rawStream);
        pipelineRef.current = pipeline;

        const startSegmentRecorder = () => {
          if (callStateRef.current !== "connected") return;
          chunksRef.current = [];
          const rec = new MediaRecorder(pipeline.cleanedStream);
          recorderRef.current = rec;
          rec.ondataavailable = async (ev) => {
            if (mutedRef.current || ev.data.size < 128) return;
            if (conn.mode === "eleven-convai" && conn.sendAudioChunk) {
              const buf = await ev.data.arrayBuffer();
              const bytes = new Uint8Array(buf);
              let bin = "";
              for (let i = 0; i < bytes.length; i += 1) {
                bin += String.fromCharCode(bytes[i] ?? 0);
              }
              conn.sendAudioChunk(btoa(bin));
            } else {
              chunksRef.current.push(ev.data);
            }
          };
          rec.onstop = async () => {
            if (
              callStateRef.current !== "connected" ||
              conn.mode === "eleven-convai"
            ) {
              return;
            }
            const blob = new Blob(chunksRef.current, {
              type: rec.mimeType || "audio/webm",
            });
            chunksRef.current = [];
            if (blob.size < 600) {
              detectorRef.current.reset();
              startSegmentRecorder();
              return;
            }

            setAgentPhase("executing");
            try {
              const stt = await voiceClient.transcribe({ file: blob });
              if (stt.text.trim()) {
                setTranscript((prev) => [
                  ...prev.slice(-14),
                  {
                    id: `${Date.now()}-u`,
                    speaker: `You (${stt.provider})`,
                    text: stt.text,
                  },
                ]);
                const askRes = await fetch("/api/recruiter/ask", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ question: stt.text }),
                });
                if (askRes.ok) {
                  const ans = (await askRes.json()) as { answer?: string };
                  if (ans.answer) {
                    setTranscript((prev) => [
                      ...prev.slice(-14),
                      {
                        id: `${Date.now()}-a`,
                        speaker: "Recruiter AI",
                        text: ans.answer ?? "",
                      },
                    ]);
                    conn.sendText(ans.answer);
                  }
                }
              }
            } catch {
              // ignore transient STT errors
            } finally {
              if (callStateRef.current === "connected") {
                detectorRef.current.reset();
                setAgentPhase("listening");
                startSegmentRecorder();
              }
            }
          };
          rec.start(conn.mode === "eleven-convai" ? 300 : 250);
        };

        callStateRef.current = "connected";
        setCallState("connected");
        setAgentPhase("listening");
        startSegmentRecorder();

        let lastPhase: PausePhase = "listening";
        let bargeSince = 0;
        const vadLoop = () => {
          if (callStateRef.current !== "connected") return;
          const { voiceEnergy } = pipeline.sampleSpeechBands();

          if (mutedRef.current) {
            pipeline.applyNoiseGate(false, 0.2);
            rafRef.current = requestAnimationFrame(vadLoop);
            return;
          }

          // Hands-free barge-in if user speaks while AI is talking
          if (activeAudioRef.current && !activeAudioRef.current.paused) {
            if (voiceEnergy > 0.24) {
              if (bargeSince === 0) bargeSince = Date.now();
              if (Date.now() - bargeSince > 250) {
                stopAiPlayback();
                conn.interrupt?.();
                detectorRef.current.reset();
                setAgentPhase("listening");
              }
            } else {
              bargeSince = 0;
            }
            rafRef.current = requestAnimationFrame(vadLoop);
            return;
          }

          if (conn.mode !== "eleven-convai") {
            const snap = detectorRef.current.update(voiceEnergy);
            pipeline.applyNoiseGate(snap.speakingActive, snap.noiseFloor);
            if (snap.phase !== lastPhase) {
              lastPhase = snap.phase;
              if (snap.phase === "speaking") setAgentPhase("speaking");
              else if (snap.phase === "thinking_pause")
                setAgentPhase("thinking_pause");
              else if (snap.phase === "listening") setAgentPhase("listening");
            }
            if (
              snap.phase === "commit" &&
              recorderRef.current &&
              recorderRef.current.state === "recording"
            ) {
              recorderRef.current.stop();
            }
          }

          rafRef.current = requestAnimationFrame(vadLoop);
        };
        rafRef.current = requestAnimationFrame(vadLoop);
      } else {
        callStateRef.current = "connected";
        setCallState("connected");
      }
    } catch (err) {
      endCall();
      setError(
        err instanceof Error ? err.message : "Failed to start browser call.",
      );
    }
  }, [endCall, selectedProvider, stopAiPlayback, systemPrompt, username]);

  const phaseText =
    agentPhase === "speaking"
      ? "Hearing instruction (noise-cleaned)"
      : agentPhase === "thinking_pause"
        ? "Paused — listening if you have more…"
        : agentPhase === "executing"
          ? "AI agent working on instruction…"
          : agentPhase === "ai_speaking"
            ? "Speaking (just talk to interrupt)"
            : "Listening (ambient noise filtered)";

  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
          <Radio className="size-3.5" aria-hidden="true" />
          <span>{title}</span>
        </div>
        <Badge
          dot
          tone={
            callState === "connected"
              ? "ok"
              : callState === "connecting"
                ? "signal"
                : "default"
          }
        >
          {callState === "connected" ? activeProvider : modeLabel}
        </Badge>
      </div>

      {callState === "connected" ? (
        <div className="mb-3 rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 font-mono text-3xs text-cd-text">
          {phaseText}
        </div>
      ) : null}

      <div className="mb-3">
        <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
          Call Engine Preference
        </label>
        <select
          value={selectedProvider}
          disabled={callState !== "idle"}
          onChange={(e) =>
            setSelectedProvider(e.target.value as VoiceProviderName | "auto")
          }
          className="w-full rounded-lg border border-cd-line bg-cd-bg px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none disabled:opacity-60"
        >
          <option value="auto">Auto (Fish Live-3 → ElevenLabs → Hybrid)</option>
          <option value="fish-audio">Fish Audio (live-3)</option>
          <option value="elevenlabs">ElevenLabs (ConvAI / Scribe)</option>
          <option value="edge-tts">Hybrid Edge Fallback</option>
        </select>
      </div>

      <div className="flex flex-wrap gap-2">
        {callState === "idle" ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void startCall()}
          >
            <Phone className="size-3.5" aria-hidden="true" />
            <span>Start Browser Call</span>
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMuted((m) => !m)}
            >
              {muted ? (
                <MicOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Mic className="size-3.5" aria-hidden="true" />
              )}
              <span>{muted ? "Unmute" : "Mute"}</span>
            </Button>
            <Button type="button" variant="danger" size="sm" onClick={endCall}>
              <PhoneOff className="size-3.5" aria-hidden="true" />
              <span>End Call</span>
            </Button>
          </>
        )}
      </div>

      {error ? (
        <p className="mt-2 font-mono text-3xs text-cd-text">{error}</p>
      ) : null}

      {transcript.length > 0 ? (
        <div className="mt-3 max-h-40 space-y-1.5 overflow-y-auto border-t border-cd-line pt-2 text-xs">
          {transcript.map((item) => (
            <div key={item.id} className="text-cd-text-soft">
              <span className="font-mono text-3xs text-cd-muted uppercase">
                {item.speaker}:{" "}
              </span>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
