/**
 * @file voice-orb.tsx
 * @description Particle voice orb control for JARVIS Brain (/admin/brain).
 *              Uses the shared `useLiveVoiceCall` hook for Murf Falcon 2.1 audio streaming,
 *              Edge-TTS fallback, Groq Whisper transcription, and live AnalyserNode drive.
 *
 * @responsibilities
 * - Render the shared particle sphere (no GLTF load) colored with --color-arc and --color-gold.
 * - Drive particle energy and spin from mic input or playback amplitude via useLiveVoiceCall.
 * - Manage listening, thinking, speaking, past replay, and Murf/Edge voice selection.
 *
 * @dependencies
 * - three: Lightweight WebGLRenderer + PerspectiveCamera
 * - src/components/admin/brain/particle-sphere.ts: Shared point-cloud sphere
 * - src/hooks/use-live-voice-call.ts: Shared live voice pipeline hook
 * - src/lib/reduced-motion.ts: Reduced motion guard
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { Mic, RotateCcw, Square, Volume2 } from "lucide-react";
import { createParticleSphereField } from "@/components/admin/brain/particle-sphere";
import {
  useLiveVoiceCall,
  type VoiceCallPhase,
  type VoiceTurnCompletedPayload,
} from "@/hooks/use-live-voice-call";
import { cn } from "@/lib/cn";
import { prefersReducedMotion } from "@/lib/reduced-motion";

export type { VoiceTurnCompletedPayload };
export type VoiceOrbPhase = VoiceCallPhase;

interface VoiceOrbProps {
  onVoiceTurnComplete?: (payload: VoiceTurnCompletedPayload) => void;
  latestAssistantReply?: string;
  compact?: boolean;
  className?: string;
}

function getPhaseLabel(phase: VoiceOrbPhase): string {
  switch (phase) {
    case "listening":
      return "Listening";
    case "thinking":
      return "Thinking";
    case "speaking":
      return "Speaking";
    case "muted":
      return "Muted";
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
  const canvasMountRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const phaseRef = useRef<VoiceOrbPhase>("idle");

  const {
    phase,
    errorMessage,
    voices,
    selectedDropdownValue,
    canReplayPast,
    amplitudeRef,
    triggerPrimaryAction,
    replayPast,
    handleVoiceChange,
  } = useLiveVoiceCall({
    onVoiceTurnComplete,
    latestAssistantReply,
  });

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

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
    const timer = new THREE.Timer();
    timer.connect(document);
    let rafId = 0;

    const animate = (time: number) => {
      rafId = requestAnimationFrame(animate);
      timer.update(time);
      const elapsed = timer.getElapsed();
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
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      timer.dispose();
      field.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [amplitudeRef, compact]);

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
        <button
          type="button"
          onClick={triggerPrimaryAction}
          aria-label={
            phase === "idle" || phase === "muted"
              ? "Start live voice turn"
              : phase === "listening"
                ? "Finish speaking and send voice turn"
                : "Interrupt voice response"
          }
          className={cn(
            "relative shrink-0 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-gold",
            "border-2 border-gold/60 bg-bg/90",
            phase !== "idle" &&
              phase !== "muted" &&
              "border-gold ring-2 ring-gold/40",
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
            {phase === "idle" || phase === "muted" ? (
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
                phase === "idle" || phase === "muted"
                  ? "text-ink-soft"
                  : "text-arc font-semibold",
              )}
            >
              {getPhaseLabel(phase)}
            </p>
            <p className="text-[10px] font-mono text-mute">
              {phase === "idle" || phase === "muted"
                ? "Voice orb ready"
                : phase === "listening"
                  ? "Click orb to send"
                  : "Click orb to interrupt"}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void replayPast()}
              disabled={!canReplayPast && phase === "idle"}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-bg/70 px-2.5 py-0.5 text-[10px] font-mono text-ink-soft hover:border-gold/60 hover:text-gold disabled:opacity-40 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              Past
            </button>
          </div>
        </div>
      </div>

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
            disabled={phase === "thinking" || phase === "speaking"}
            className="jarvis-select w-full h-7 rounded-md border border-line bg-bg px-2 text-[10px] font-mono text-ink-body focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-60"
          >
            {voices.map((voice) => (
              <option
                key={`${voice.provider}:${voice.id}`}
                value={`${voice.provider}:${voice.id}`}
              >
                {voice.name} ({voice.provider === "murf" ? "Murf" : "Edge"})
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
