/**
 * @file live-call-drawer.tsx
 * @description Inline Center Voice Stage replacing the transcript column during Live Call.
 *              Renders the running voice transcript (JARVIS centered, Divyesh right bubble),
 *              the CSS arc-reactor orb driven by live AnalyserNode amplitude in the lower middle,
 *              one-word status pill (`LISTENING | THINKING | SPEAKING | MUTED`),
 *              Murf Falcon 2.1 voice selector, and Mute, Send/Interrupt, End, and Close controls.
 *
 * @responsibilities
 * - Auto-start listening when mounted inside Center and clean up audio/mic on unmount or Close/End.
 * - Render assistant replies centered and user transcripts as right-aligned bubbles.
 * - Drive `--reactor-level` CSS custom property from live AnalyserNode amplitude.
 * - Surface pending approval proposals inline so voice-triggered updates remain actionable.
 *
 * @dependencies
 * - src/hooks/use-live-voice-call.ts: Shared Murf + Whisper live voice turn controller
 * - src/components/ui/badge.tsx: Status and proposal badges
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

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Clock,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Square,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useLiveVoiceCall,
  type VoiceCallPhase,
  type VoiceTurnCompletedPayload,
} from "@/hooks/use-live-voice-call";
import { useMountedNowMs } from "@/hooks/use-mounted-now-ms";
import { cn } from "@/lib/cn";
import { formatProposalExpiryHint } from "@/lib/ist-format";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";

interface LiveCallStageProps {
  messages: ChatMessageRecord[];
  proposals?: JarvisProposalRecord[];
  proposalFeedback?: {
    tone: "emerald" | "danger";
    text: string;
  } | null;
  onClose: () => void;
  onVoiceTurnComplete?: (payload: VoiceTurnCompletedPayload) => void;
  latestAssistantReply?: string;
  onApproveProposal?: (proposal: JarvisProposalRecord) => void;
  onSkipProposal?: (proposal: JarvisProposalRecord) => void;
  isProposalPending?: boolean;
  resolvingProposalId?: string | null;
}

type StageStatusWord = "LISTENING" | "THINKING" | "SPEAKING" | "MUTED";

function getOneWordStatus(
  phase: VoiceCallPhase,
  isMuted: boolean,
): StageStatusWord {
  if (phase === "thinking") return "THINKING";
  if (phase === "speaking") return "SPEAKING";
  if (isMuted || phase === "muted") return "MUTED";
  if (phase === "listening") return "LISTENING";
  return "LISTENING";
}

export function LiveCallStage({
  messages,
  proposals = [],
  proposalFeedback = null,
  onClose,
  onVoiceTurnComplete,
  latestAssistantReply,
  onApproveProposal,
  onSkipProposal,
  isProposalPending = false,
  resolvingProposalId = null,
}: LiveCallStageProps) {
  const transcriptRef = useRef<HTMLDivElement>(null);
  const reactorRef = useRef<HTMLDivElement>(null);
  const mountedNowMs = useMountedNowMs();
  const [interviewMode, setInterviewMode] = useState(false);
  const [scoringBusy, setScoringBusy] = useState(false);
  const [scorecardSummary, setScorecardSummary] = useState<string | null>(null);

  const handleAmplitudeChange = useCallback((level: number) => {
    reactorRef.current?.style.setProperty("--reactor-level", level.toFixed(3));
  }, []);

  const voice = useLiveVoiceCall({
    onVoiceTurnComplete,
    onAmplitudeChange: handleAmplitudeChange,
    latestAssistantReply,
    continuousCall: true,
    interviewMode,
  });

  const {
    startListeningTurn,
    endCall,
    phase,
    isMuted,
    errorMessage,
    interimTranscript,
    voices,
    selectedDropdownValue,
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
    void startListeningTurnRef.current();
    return () => {
      endCallRef.current();
    };
  }, []);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, phase, proposals.length]);

  const handleCloseStage = useCallback(() => {
    endCall();
    onClose();
  }, [endCall, onClose]);

  const handleFinishWithScorecard = useCallback(async () => {
    const recentTurns = messages.slice(-12).map((m) => ({
      role: m.role === "user" ? ("user" as const) : ("assistant" as const),
      content: m.content,
    }));
    if (recentTurns.length < 2) {
      handleCloseStage();
      return;
    }
    setScoringBusy(true);
    try {
      const res = await fetch("/api/jarvis/interview/scorecard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turns: recentTurns }),
      });
      const json = await res.json();
      if (res.ok && json.markdownReport) {
        setScorecardSummary(json.markdownReport);
        onVoiceTurnComplete?.({
          userTranscript: "",
          assistantReply: json.markdownReport,
          assistantMessageId: `scorecard_${Date.now()}`,
          mutatedDomains: [],
          hasProposals: false,
          proposalsChanged: false,
          voiceProvider: "system",
        });
      }
    } finally {
      setScoringBusy(false);
    }
  }, [handleCloseStage, messages, onVoiceTurnComplete]);

  const statusWord = getOneWordStatus(phase, isMuted);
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
    <div
      data-testid="live-call-stage"
      className="flex flex-1 flex-col min-h-0 bg-bg/40"
    >
      {/* Voice Stage Header */}
      <div className="flex flex-wrap items-center justify-between border-b border-line px-4 py-2.5 shrink-0 gap-2 bg-surface">
        <div className="flex items-center gap-2.5 min-w-0">
          <p className="text-[10px] font-mono uppercase tracking-widest text-arc">
            Voice Link
          </p>
          <h2 className="font-display text-lg font-bold uppercase tracking-wider text-ink">
            {interviewMode ? "Mock Interview" : "Live Call"}
          </h2>
          <span
            role="status"
            aria-live="polite"
            data-testid="live-call-status"
            className={cn(
              "inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-mono font-bold tracking-widest uppercase",
              statusToneClass,
            )}
          >
            {statusWord}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Live Call Voice Mode"
            className="inline-flex rounded-lg border border-line bg-bg p-0.5 font-mono text-[10px]"
          >
            <button
              type="button"
              onClick={() => setInterviewMode(false)}
              className={cn(
                "rounded-md px-2 py-1 transition",
                !interviewMode
                  ? "bg-arc/20 text-arc font-bold"
                  : "text-mute hover:text-ink",
              )}
            >
              Operator
            </button>
            <button
              type="button"
              onClick={() => setInterviewMode(true)}
              className={cn(
                "rounded-md px-2 py-1 transition",
                interviewMode
                  ? "bg-gold/20 text-gold font-bold"
                  : "text-mute hover:text-ink",
              )}
            >
              Mock Interviewer
            </button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleCloseStage}
            aria-label="Close live call"
            className="h-7 px-2 text-xs font-mono text-mute hover:text-ink gap-1 shrink-0"
          >
            <X className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Close</span>
          </Button>
        </div>
      </div>

      {interviewMode && (
        <div className="border-b border-gold/30 bg-gold/10 px-4 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono text-gold">
          <span>
            Hands-Free Commute Mock Interview Mode active (1 crisp question at a
            time)
          </span>
          <button
            type="button"
            disabled={scoringBusy}
            onClick={() => void handleFinishWithScorecard()}
            className="rounded border border-gold/50 bg-bg px-2.5 py-0.5 text-[10px] font-bold uppercase text-gold hover:bg-gold/15 disabled:opacity-50"
          >
            {scoringBusy ? "Scoring..." : "End & Scorecard"}
          </button>
        </div>
      )}

      {scorecardSummary && (
        <div className="border-b border-emerald/35 bg-emerald/10 px-4 py-2 text-xs font-mono text-emerald-200 whitespace-pre-wrap max-h-40 overflow-y-auto">
          {scorecardSummary}
        </div>
      )}

      {/* Proposal resolution announcement inside Live Call */}
      <div aria-live="polite" className="px-4 shrink-0">
        {proposalFeedback && (
          <p
            role="status"
            className={
              proposalFeedback.tone === "emerald"
                ? "mt-2 rounded border border-emerald/40 bg-emerald/10 px-3 py-1.5 text-xs font-mono text-emerald"
                : "mt-2 rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs font-mono text-danger"
            }
          >
            {proposalFeedback.text}
          </p>
        )}
      </div>

      {/* Running Transcript Stage: Assistant centered, User bubble on right */}
      <div
        ref={transcriptRef}
        data-testid="voice-stage-transcript"
        className="flex-1 overflow-y-auto px-4 py-4 space-y-4 min-h-56 max-h-96 font-body"
      >
        {messages.length === 0 &&
        phase !== "thinking" &&
        proposals.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center space-y-1.5">
            <p className="font-display text-lg font-bold uppercase text-ink">
              Voice stage active
            </p>
            <p className="max-w-sm text-[11px] font-mono text-mute leading-relaxed">
              Speak naturally to set targets, create habits or tasks, set
              reminders, or ask questions. Tap the orb to send immediately.
            </p>
          </div>
        ) : (
          <>
            {messages.map((msg) =>
              msg.role === "user" ? (
                <div key={msg.id} className="flex flex-col items-end">
                  <span className="text-[10px] font-mono font-bold uppercase text-amber mb-0.5 px-1">
                    Divyesh
                  </span>
                  <div className="rounded-2xl rounded-br-sm border border-line bg-surface px-3.5 py-2 max-w-md text-xs leading-relaxed text-ink">
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                </div>
              ) : (
                <div
                  key={msg.id}
                  className="flex flex-col items-center text-center py-1"
                >
                  <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-arc mb-1">
                    JARVIS
                  </span>
                  <p className="max-w-lg text-sm leading-relaxed text-ink whitespace-pre-wrap">
                    {msg.content}
                  </p>
                </div>
              ),
            )}

            {phase === "thinking" && (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-2 text-xs font-mono text-amber"
              >
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                <span>Transcribing and executing...</span>
              </div>
            )}

            {proposals.length > 0 && onApproveProposal && onSkipProposal && (
              <div className="space-y-2 pt-2 max-w-lg mx-auto">
                {proposals.map((proposal) => {
                  const isBusy =
                    isProposalPending && resolvingProposalId === proposal.id;
                  return (
                    <div
                      key={proposal.id}
                      data-testid="transcript-proposal-card"
                      className="rounded-xl border border-amber/60 bg-amber/10 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge className="border-amber/50 bg-amber/15 text-amber font-mono text-[10px] uppercase">
                          Pending Approval · {proposal.source}
                        </Badge>
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-mute tabular-nums">
                          <Clock className="size-3" aria-hidden="true" />
                          {formatProposalExpiryHint(
                            proposal.expiresAt,
                            mountedNowMs,
                          )}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-ink leading-relaxed tabular-nums">
                        {proposal.summary}
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => onApproveProposal(proposal)}
                          className="bg-emerald text-bg hover:bg-emerald/90 font-mono text-xs h-7 px-2.5 font-bold gap-1"
                        >
                          <Check className="size-3" aria-hidden="true" />
                          {isBusy ? "Approving..." : "Approve"}
                        </Button>
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => onSkipProposal(proposal)}
                          className="border-line text-ink-soft hover:border-danger/60 hover:text-danger font-mono text-xs h-7 px-2.5 gap-1"
                        >
                          <X className="size-3" aria-hidden="true" />
                          Skip
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Lower-Middle Arc-Reactor Orb & Controls */}
      <div className="border-t border-line bg-surface/95 px-4 py-4 flex flex-col items-center gap-3 shrink-0">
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
            className="arc-reactor-ring size-32 border border-line bg-bg/90 p-2 shadow-xl"
          >
            <div
              aria-hidden="true"
              data-active={
                phase !== "idle" && phase !== "muted" ? "true" : "false"
              }
              className="arc-reactor-orbit absolute inset-1.5 pointer-events-none"
            />
            <div
              aria-hidden="true"
              className={cn(
                "arc-reactor-core relative z-10 size-20 rounded-full border-2 flex items-center justify-center bg-bg/95 transition-colors",
                statusWord === "SPEAKING"
                  ? "border-emerald shadow-[0_0_24px_color-mix(in_oklab,var(--color-emerald)_35%,transparent)]"
                  : statusWord === "THINKING"
                    ? "border-amber shadow-[0_0_24px_color-mix(in_oklab,var(--color-amber)_35%,transparent)]"
                    : statusWord === "MUTED"
                      ? "border-danger/60"
                      : "border-arc shadow-[0_0_24px_color-mix(in_oklab,var(--color-arc)_35%,transparent)]",
              )}
            >
              <div className="size-10 rounded-full border border-line flex items-center justify-center bg-surface">
                {isMuted || statusWord === "MUTED" ? (
                  <MicOff className="size-4 text-danger" aria-hidden="true" />
                ) : isBusyTurn ? (
                  <Square
                    className="size-3.5 fill-current text-amber"
                    aria-hidden="true"
                  />
                ) : (
                  <Mic className="size-4 text-arc" aria-hidden="true" />
                )}
              </div>
            </div>
          </div>
        </button>

        {(phase === "listening" || phase === "thinking") &&
          interimTranscript && (
            <p
              aria-live="polite"
              className="w-full max-w-md rounded-lg border border-arc/30 bg-bg/85 px-3 py-1.5 text-center text-xs font-mono text-ink-soft line-clamp-2"
            >
              {interimTranscript}
            </p>
          )}

        {errorMessage && (
          <p
            role="alert"
            className="w-full max-w-md rounded-lg border border-danger/40 bg-danger/10 px-3 py-1.5 text-center text-xs font-mono text-danger"
          >
            {errorMessage}
          </p>
        )}

        <div className="w-full max-w-md flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={toggleMute}
            className={cn(
              "h-9 px-3 font-mono text-xs gap-1.5 border",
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
            className="h-9 px-3 font-mono text-xs gap-1.5 border border-line text-ink-soft hover:border-amber/60 hover:text-amber"
          >
            <Square className="size-3" aria-hidden="true" />
            {phase === "listening" ? "Send" : "Interrupt"}
          </Button>

          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={handleCloseStage}
            className="h-9 px-3 font-mono text-xs gap-1.5 border border-danger/50 bg-danger/15 text-danger hover:bg-danger hover:text-bg font-bold"
          >
            <PhoneOff className="size-3.5" aria-hidden="true" />
            End
          </Button>

          {voices.length > 0 && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="stage-voice-select" className="sr-only">
                Murf Falcon 2.1 Voice
              </label>
              <select
                id="stage-voice-select"
                name="stageVoice"
                value={selectedDropdownValue}
                onChange={(e) => void handleVoiceChange(e.target.value)}
                disabled={isBusyTurn}
                className="jarvis-select h-9 rounded-lg border border-line bg-bg px-2.5 text-[11px] font-mono text-ink-body focus-visible:outline-2 focus-visible:outline-arc disabled:opacity-60"
              >
                {voices.map((v) => (
                  <option
                    key={`${v.provider}:${v.id}`}
                    value={`${v.provider}:${v.id}`}
                  >
                    {v.name} ({v.provider === "murf" ? "Murf" : "Edge"})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export { LiveCallStage as LiveCallDrawer };
