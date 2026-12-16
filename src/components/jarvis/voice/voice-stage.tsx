/**
 * @file voice-stage.tsx
 * @description Monochrome Voice AI Stage visualizer with animated frequency bars,
 *              live interim transcript, auto-speak toggle, and barge-in stop control.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { Loader2, Mic, MicOff, Square, Volume2, VolumeX } from "lucide-react";
import type { VoiceState } from "@/hooks/use-jarvis-voice";
import type { PausePhase } from "@/lib/audio-dsp";
import type { LiveEndpointReason } from "@/hooks/use-jarvis-voice";
import { cn } from "@/lib/cn";

interface VoiceStagePanelProps {
  voiceState: VoiceState;
  bars: number[];
  interimTranscript: string;
  lastTranscript: string;
  error: string | null;
  speakEnabled: boolean;
  liveMode?: boolean;
  pausePhase?: PausePhase;
  voiceEngineLabel?: string | null;
  liveActionLabel?: string | null;
  autoSendCapMs?: number;
  captionStatus?: string | null;
  usingServerTranscription?: boolean;
  lastEndpointReason?: LiveEndpointReason | null;
  onToggleSpeak: () => void;
  onToggleLiveMode?: () => void;
  onToggleListening: () => void;
  onSendNow?: () => void;
  onStopPlayback: () => void;
  onStopAll?: () => void;
  compact?: boolean;
}

export function VoiceStagePanel({
  voiceState,
  bars,
  interimTranscript,
  lastTranscript,
  error,
  speakEnabled,
  liveMode = true,
  pausePhase,
  voiceEngineLabel,
  liveActionLabel,
  autoSendCapMs = 1600,
  captionStatus,
  usingServerTranscription = false,
  lastEndpointReason = null,
  onToggleSpeak,
  onToggleLiveMode,
  onToggleListening,
  onSendNow,
  onStopPlayback,
  onStopAll,
  compact = false,
}: VoiceStagePanelProps) {
  const endpointLabels: Record<LiveEndpointReason, string> = {
    "caption-stable": "Last send: caption stable",
    "utterance-ceiling": "Last send: utterance ceiling",
    "no-caption-cap": "Last send: no-caption timeout",
    "energy-plateau": "Last send: steady noise plateau",
    "max-utterance": "Last send: max utterance",
    silence: "Last send: silence",
    "send-now": "Last send: Send now",
  };
  const capSec = (autoSendCapMs / 1000).toFixed(1).replace(/\.0$/, "");
  const liveAutoLabel = `Hearing you · auto-sends after ~${capSec}s or tap Send now`;
  const listeningLabel = !liveMode
    ? "Listening (noise-cleaned) · tap to send"
    : pausePhase === "calibrating"
      ? "Calibrating room noise…"
      : pausePhase === "speaking"
        ? liveAutoLabel
        : pausePhase === "thinking_pause"
          ? "Finishing your turn…"
          : `Live Call · ${liveAutoLabel}`;

  const statusLabel =
    voiceState === "listening"
      ? listeningLabel
      : voiceState === "thinking"
        ? liveActionLabel || "AI agent executing instruction…"
        : voiceState === "speaking"
          ? `Speaking${voiceEngineLabel ? ` (${voiceEngineLabel})` : ""} · talk or tap to interrupt`
          : liveMode
            ? "Live Call ready · Fish Audio / ElevenLabs"
            : "Voice ready · tap mic or Orb";

  return (
    <div
      className={cn(
        "rounded-xl border border-cd-line bg-cd-surface/90 backdrop-blur-md transition-all",
        voiceState === "listening" && "border-cd-text shadow-lg",
        compact ? "px-3 py-2.5" : "p-4",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onToggleListening}
            aria-label={
              voiceState === "listening"
                ? "Stop and send"
                : voiceState === "thinking"
                  ? "Stop voice execution"
                  : voiceState === "speaking"
                    ? "Interrupt and listen"
                    : "Start voice input"
            }
            className={cn(
              "relative flex size-9 shrink-0 items-center justify-center rounded-full border transition-all",
              voiceState === "listening"
                ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                : voiceState === "speaking"
                  ? "border-cd-ok bg-cd-ok/15 text-cd-ok"
                  : "border-cd-line bg-cd-bg text-cd-text hover:border-cd-text",
            )}
          >
            {voiceState === "thinking" ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : voiceState === "listening" ? (
              <MicOff className="size-4" aria-hidden="true" />
            ) : voiceState === "speaking" ? (
              <Square className="size-3.5" aria-hidden="true" />
            ) : (
              <Mic className="size-4" aria-hidden="true" />
            )}
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  voiceState === "listening"
                    ? "animate-ping bg-cd-text"
                    : voiceState === "speaking"
                      ? "animate-pulse bg-cd-ok"
                      : "bg-cd-muted",
                )}
              />
              <span>{statusLabel}</span>
            </div>
            <p className="mt-0.5 truncate text-xs text-cd-text">
              {interimTranscript ||
                lastTranscript ||
                "Speak naturally — tasks, research, Obsidian, Gmail, or browser."}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Monochrome Spectrum Bars */}
          <div
            className="hidden h-7 items-center gap-0.5 sm:flex"
            aria-hidden="true"
          >
            {bars.slice(0, 12).map((val, idx) => (
              <span
                key={idx}
                className={cn(
                  "w-0.5 rounded-full transition-all duration-75",
                  voiceState === "speaking"
                    ? "bg-cd-ok"
                    : voiceState === "listening"
                      ? "bg-cd-text"
                      : "bg-cd-line-strong",
                )}
                style={{
                  height: `${Math.max(4, Math.round(val * 24))}px`,
                }}
              />
            ))}
          </div>

          {voiceState === "listening" && liveMode && onSendNow ? (
            <button
              type="button"
              onClick={onSendNow}
              className="rounded-lg border border-cd-text bg-cd-btn-bg px-2 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
            >
              Send now
            </button>
          ) : null}

          {onToggleLiveMode ? (
            <button
              type="button"
              onClick={onToggleLiveMode}
              title={
                liveMode
                  ? "Live hands-free mode ON (auto-send on pause & auto-listen)"
                  : "Manual push-to-talk mode"
              }
              className={cn(
                "rounded-lg border px-2 py-1 font-mono text-3xs uppercase transition-colors",
                liveMode
                  ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "border-cd-line bg-cd-bg text-cd-muted hover:text-cd-text",
              )}
            >
              {liveMode ? "Live" : "Manual"}
            </button>
          ) : null}

          {voiceState !== "idle" ? (
            <button
              type="button"
              onClick={onStopAll ?? onStopPlayback}
              title={
                liveMode
                  ? "End live voice call"
                  : voiceState === "listening"
                    ? "Cancel listening without sending"
                    : "Stop AI execution"
              }
              className="inline-flex items-center gap-1 rounded-lg border border-cd-line bg-cd-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-text uppercase transition-colors hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink"
            >
              <Square className="size-2.5 fill-current" aria-hidden="true" />
              <span>{liveMode ? "End Call" : "Stop"}</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onToggleSpeak}
            title={speakEnabled ? "Mute voice replies" : "Enable voice replies"}
            aria-label={
              speakEnabled ? "Mute voice replies" : "Enable voice replies"
            }
            className="rounded-lg border border-cd-line bg-cd-bg p-1.5 text-cd-muted transition-colors hover:border-cd-text hover:text-cd-text"
          >
            {speakEnabled ? (
              <Volume2 className="size-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {captionStatus ? (
        <p className="mt-2 font-mono text-3xs text-cd-muted">
          Captions unavailable: {captionStatus}
          {usingServerTranscription
            ? " · Turn will use server transcription"
            : null}
        </p>
      ) : usingServerTranscription ? (
        <p className="mt-2 font-mono text-3xs text-cd-muted">
          Using server transcription for this turn
        </p>
      ) : null}

      {lastEndpointReason && voiceState !== "listening" ? (
        <p className="mt-2 font-mono text-3xs text-cd-muted">
          {endpointLabels[lastEndpointReason]}
        </p>
      ) : null}

      {error ? (
        <p className="mt-2 font-mono text-3xs text-cd-bad">{error}</p>
      ) : null}
    </div>
  );
}
