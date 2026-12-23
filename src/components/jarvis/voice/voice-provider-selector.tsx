/**
 * @file voice-provider-selector.tsx
 * @description Monochrome VoiceProviderSelector component showing configured status,
 *              capabilities, and DB/ENV key source per voice use case.
 */

"use client";

import type { VoiceHealthResponse } from "@/lib/voice-provider";

export type VoiceSelectorUseCase =
  "tts" | "streaming" | "realtime" | "voice-agent" | "stt";

interface VoiceProviderSelectorProps {
  useCase: VoiceSelectorUseCase;
  value: string;
  onChange: (provider: string) => void;
  health?: VoiceHealthResponse | null;
  label?: string;
}

const USE_CASE_OPTIONS: Record<
  VoiceSelectorUseCase,
  Array<{ id: string; label: string; capNote: string }>
> = {
  tts: [
    { id: "auto", label: "Auto (Fallback Chain)", capNote: "Priority order" },
    {
      id: "fish-audio",
      label: "Fish Audio (s2.1-pro-free)",
      capNote: "Cloning + Low Latency",
    },
    {
      id: "elevenlabs",
      label: "ElevenLabs (Turbo v2.5)",
      capNote: "Neural + Cloning",
    },
    { id: "murf", label: "Murf AI Studio", capNote: "Studio + Cap Guard" },
    { id: "openai", label: "OpenAI TTS", capNote: "tts-1 / tts-1-hd" },
    { id: "azure", label: "Azure Neural Speech", capNote: "Enterprise SSML" },
    { id: "google", label: "Google Cloud TTS", capNote: "WaveNet / Studio" },
    { id: "edge-tts", label: "Edge TTS (Free)", capNote: "No key needed" },
  ],
  streaming: [
    { id: "auto", label: "Auto (Fallback Chain)", capNote: "SSE streaming" },
    { id: "fish-audio", label: "Fish Audio", capNote: "HTTP chunk stream" },
    { id: "elevenlabs", label: "ElevenLabs", capNote: "Turbo stream" },
    { id: "murf", label: "Murf AI", capNote: "Stream endpoint" },
    { id: "openai", label: "OpenAI TTS", capNote: "Chunked MP3" },
    { id: "edge-tts", label: "Edge TTS (Free)", capNote: "No key needed" },
  ],
  realtime: [
    {
      id: "auto",
      label: "Auto (Fish Live-3 → ElevenLabs)",
      capNote: "Browser WS",
    },
    {
      id: "fish-audio",
      label: "Fish Audio (live-3)",
      capNote: "Duplex WS proxy",
    },
    {
      id: "elevenlabs",
      label: "ElevenLabs Realtime / ConvAI",
      capNote: "Signed WS URL",
    },
    { id: "edge-tts", label: "Hybrid Edge Fallback", capNote: "WS text → MP3" },
  ],
  "voice-agent": [
    {
      id: "auto",
      label: "Auto (Fish Agents → ElevenAgents)",
      capNote: "Recruiter AI",
    },
    { id: "fish-audio", label: "Fish Audio Agents", capNote: "Hosted live-3" },
    {
      id: "elevenlabs",
      label: "ElevenAgents (ConvAI)",
      capNote: "Signed WS widget",
    },
  ],
  stt: [
    {
      id: "auto",
      label: "Auto (ElevenLabs Scribe → Groq → Gemini)",
      capNote: "Multi-provider STT",
    },
    {
      id: "elevenlabs",
      label: "ElevenLabs Scribe v2",
      capNote: "Diarization + 90+ langs",
    },
    { id: "fish-audio", label: "Fish Audio ASR", capNote: "Integrated ASR" },
    { id: "groq", label: "Groq Whisper Large v3", capNote: "Fast free tier" },
    {
      id: "gemini",
      label: "Gemini 2.5 Flash Audio",
      capNote: "Multimodal fallback",
    },
  ],
};

export function VoiceProviderSelector({
  useCase,
  value,
  onChange,
  health,
  label,
}: VoiceProviderSelectorProps) {
  const options = USE_CASE_OPTIONS[useCase];

  return (
    <div>
      {label ? (
        <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
          {label}
        </label>
      ) : null}
      <select
        value={value || "auto"}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
      >
        {options.map((opt) => {
          const provHealth =
            opt.id !== "auto" ? health?.providers?.[opt.id] : undefined;
          const statusSuffix = provHealth
            ? provHealth.healthy
              ? " [Ready]"
              : provHealth.configured
                ? " [Degraded]"
                : " [No Key]"
            : "";
          return (
            <option key={opt.id} value={opt.id}>
              {opt.label} · {opt.capNote}
              {statusSuffix}
            </option>
          );
        })}
      </select>
    </div>
  );
}
