/**
 * @file live-call-drawer.tsx
 * @description Slide-in live voice call drawer (right rail on desktop `lg`, bottom sheet `<lg`).
 *              Built on a native `<dialog>` top-layer element with CSS arc-reactor volume ring,
 *              strict one-word call status (`LISTENING | THINKING | SPEAKING | MUTED`),
 *              Murf Falcon 2.1 voice selector, and Mute, Interrupt, and End controls.
 *
 * @responsibilities
 * - Open cleanly inside top-layer `<dialog>` via `showModal()` without unmounting sibling telemetry cards.
 * - Drive `--reactor-level` CSS custom property from live AnalyserNode amplitude.
 * - Auto-start listening when opened unless muted, and clean up audio/mic on close or End.
 * - Provide light-dismiss fallback for browsers without native `closedby="any"`.
 *
 * @dependencies
 * - src/hooks/use-live-voice-call.ts: Shared Murf + Whisper live voice turn controller
 * - src/components/ui/button.tsx: Standard command buttons
 * - src/lib/cn.ts: Class merging helper
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { useCallback, useEffect, useRef } from "react";
import { Mic, MicOff, PhoneOff, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  useLiveVoiceCall,
  type VoiceCallPhase,
  type VoiceTurnCompletedPayload,
} from "@/hooks/use-live-voice-call";
import { cn } from "@/lib/cn";

interface LiveCallDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVoiceTurnComplete?: (payload: VoiceTurnCompletedPayload) => void;
  latestAssistantReply?: string;
}

type DrawerStatusWord = "LISTENING" | "THINKING" | "SPEAKING" | "MUTED";

function getOneWordStatus(
  phase: VoiceCallPhase,
  isMuted: boolean,
  sessionOpen: boolean,
): DrawerStatusWord {
  if (phase === "thinking") return "THINKING";
  if (phase === "speaking") return "SPEAKING";
  if (isMuted || phase === "muted") return "MUTED";
  if (phase === "listening") return "LISTENING";
  if (sessionOpen && phase === "idle") return "LISTENING";
  return "MUTED";
}

export function LiveCallDrawer({
  open,
  onOpenChange,
  onVoiceTurnComplete,
  latestAssistantReply,
}: LiveCallDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const reactorRef = useRef<HTMLDivElement>(null);
  const pointerDownOutsideRef = useRef(false);

  const handleAmplitudeChange = useCallback((level: number) => {
    reactorRef.current?.style.setProperty("--reactor-level", level.toFixed(3));
  }, []);

  const voice = useLiveVoiceCall({
    onVoiceTurnComplete,
    onAmplitudeChange: handleAmplitudeChange,
    latestAssistantReply,
    continuousCall: open,
  });

  const {
    startListeningTurn,
    endCall,
    phase,
    isMuted,
    errorMessage,
    voices,
    selectedDropdownValue,
    lastTranscript,
    triggerPrimaryAction,
    toggleMute,
    interrupt,
    handleVoiceChange,
  } = voice;

  const startListeningTurnRef = useRef(startListeningTurn);
  const endCallRef = useRef(endCall);

  useEffect(() => {
    startListeningTurnRef.current = startListeningTurn;
  }, [startListeningTurn]);

  useEffect(() => {
    endCallRef.current = endCall;
  }, [endCall]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      void startListeningTurnRef.current();
    } else if (dialog.open) {
      endCallRef.current();
      dialog.close();
    }
  }, [open]);

  const closeDrawer = useCallback(() => {
    endCall();
    onOpenChange(false);
  }, [endCall, onOpenChange]);

  const statusWord = getOneWordStatus(phase, isMuted, open);
  const isBusyTurn = phase === "thinking" || phase === "speaking";

  const statusToneClass =
    statusWord === "SPEAKING"
      ? "border-emerald/50 bg-emerald/15 text-emerald"
      : statusWord === "THINKING"
        ? "border-amber/50 bg-amber/15 text-amber"
        : statusWord === "MUTED"
          ? "border-danger/40 bg-danger/10 text-danger"
          : "border-arc/50 bg-arc/15 text-arc";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="live-call-drawer-title"
      // closedby="any" enables backdrop light-dismiss natively in Chromium while pointer handlers cover Safari.
      {...({ closedby: "any" } as Record<string, string>)}
      className="live-call-dialog"
      onCancel={(e) => {
        e.preventDefault();
        closeDrawer();
      }}
      onClose={() => {
        endCall();
        onOpenChange(false);
      }}
      onPointerDown={(e) => {
        const panel = panelRef.current;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const inside =
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        pointerDownOutsideRef.current = !inside;
      }}
      onPointerUp={(e) => {
        if (!pointerDownOutsideRef.current) return;
        pointerDownOutsideRef.current = false;
        const panel = panelRef.current;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const inside =
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        if (!inside) {
          closeDrawer();
        }
      }}
    >
      <div
        ref={panelRef}
        className="h-full w-full rounded-t-2xl lg:rounded-none border-t lg:border-t-0 lg:border-l border-line bg-surface p-5 flex flex-col justify-between gap-5 shadow-2xl overflow-y-auto"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-widest text-arc">
              Voice Link
            </p>
            <h2
              id="live-call-drawer-title"
              className="font-display text-2xl font-bold uppercase tracking-wider text-ink"
            >
              Live Call
            </h2>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={closeDrawer}
            aria-label="Close live call drawer"
            className="h-8 w-8 p-0 text-mute hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* Centerpiece: CSS Arc-Reactor Ring + One-Word Status */}
        <div className="flex-1 flex flex-col items-center justify-center gap-5 py-2">
          <button
            type="button"
            onClick={triggerPrimaryAction}
            aria-label={
              statusWord === "LISTENING"
                ? "Send spoken turn now"
                : isBusyTurn
                  ? "Interrupt JARVIS audio"
                  : "Resume listening"
            }
            className="group relative cursor-pointer focus-visible:outline-2 focus-visible:outline-arc focus-visible:outline-offset-4 rounded-full"
          >
            <div
              ref={reactorRef}
              className="arc-reactor-ring size-44 border border-line bg-bg/90 p-3 shadow-xl"
            >
              <div
                aria-hidden="true"
                data-active={
                  phase !== "idle" && phase !== "muted" ? "true" : "false"
                }
                className="arc-reactor-orbit absolute inset-2 pointer-events-none"
              />
              <div
                aria-hidden="true"
                className={cn(
                  "arc-reactor-core relative z-10 size-28 rounded-full border-2 flex items-center justify-center bg-bg/95 transition-colors",
                  statusWord === "SPEAKING"
                    ? "border-emerald shadow-[0_0_24px_color-mix(in_oklab,var(--color-emerald)_35%,transparent)]"
                    : statusWord === "THINKING"
                      ? "border-amber shadow-[0_0_24px_color-mix(in_oklab,var(--color-amber)_35%,transparent)]"
                      : statusWord === "MUTED"
                        ? "border-danger/60"
                        : "border-arc shadow-[0_0_24px_color-mix(in_oklab,var(--color-arc)_35%,transparent)]",
                )}
              >
                <div className="size-14 rounded-full border border-line flex items-center justify-center bg-surface">
                  {isMuted || statusWord === "MUTED" ? (
                    <MicOff className="size-5 text-danger" aria-hidden="true" />
                  ) : isBusyTurn ? (
                    <Square
                      className="size-4 fill-current text-amber"
                      aria-hidden="true"
                    />
                  ) : (
                    <Mic className="size-5 text-arc" aria-hidden="true" />
                  )}
                </div>
              </div>
            </div>
          </button>

          <div className="text-center space-y-2">
            <span
              role="status"
              aria-live="polite"
              data-testid="live-call-status"
              className={cn(
                "inline-block rounded-full border px-3.5 py-1 text-xs font-mono font-bold tracking-widest uppercase",
                statusToneClass,
              )}
            >
              {statusWord}
            </span>

            {lastTranscript && (
              <p className="max-w-xs text-xs text-mute line-clamp-2">
                &ldquo;{lastTranscript}&rdquo;
              </p>
            )}
          </div>

          {errorMessage && (
            <p
              role="alert"
              className="w-full rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs font-mono text-danger"
            >
              {errorMessage}
            </p>
          )}
        </div>

        {/* Footer Controls */}
        <div className="space-y-3 border-t border-line pt-4">
          {voices.length > 0 && (
            <div className="space-y-1.5">
              <label
                htmlFor="drawer-voice-select"
                className="block text-[10px] font-mono uppercase tracking-wider text-mute"
              >
                Murf Falcon 2.1 Voice
              </label>
              <select
                id="drawer-voice-select"
                name="drawerVoice"
                value={selectedDropdownValue}
                onChange={(e) => void handleVoiceChange(e.target.value)}
                disabled={isBusyTurn}
                className="jarvis-select w-full h-9 rounded-lg border border-line bg-bg px-3 text-xs font-mono text-ink-body focus-visible:outline-2 focus-visible:outline-arc disabled:opacity-60"
              >
                {voices.map((v) => (
                  <option
                    key={`${v.provider}:${v.id}`}
                    value={`${v.provider}:${v.id}`}
                  >
                    {v.name} (
                    {v.provider === "murf" ? "Murf Falcon 2.1" : "Edge"})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={toggleMute}
              className={cn(
                "h-10 font-mono text-xs gap-1.5 border",
                isMuted
                  ? "border-amber/60 bg-amber/15 text-amber"
                  : "border-line text-ink-soft hover:border-arc/50",
              )}
            >
              {isMuted ? (
                <Mic className="size-3.5" aria-hidden="true" />
              ) : (
                <MicOff className="size-3.5" aria-hidden="true" />
              )}
              {isMuted ? "Unmute" : "Mute"}
            </Button>

            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!isBusyTurn && phase !== "listening"}
              onClick={() => {
                if (phase === "listening") {
                  triggerPrimaryAction();
                } else {
                  interrupt();
                }
              }}
              className="h-10 font-mono text-xs gap-1.5 border border-line text-ink-soft hover:border-amber/60 hover:text-amber"
            >
              <Square className="size-3" aria-hidden="true" />
              {phase === "listening" ? "Send" : "Interrupt"}
            </Button>

            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={closeDrawer}
              className="h-10 font-mono text-xs gap-1.5 border border-danger/50 bg-danger/15 text-danger hover:bg-danger hover:text-bg font-bold"
            >
              <PhoneOff className="size-3.5" aria-hidden="true" />
              End
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
