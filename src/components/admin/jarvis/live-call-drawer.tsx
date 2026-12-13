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
import { Loader2, Mic, MicOff, PhoneOff, Square, X } from "lucide-react";
import { ApprovalCard } from "@/components/admin/jarvis/ApprovalCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type ApprovalDecidedEvent,
  useApprovalSync,
} from "@/hooks/use-approval-sync";
import {
  useLiveVoiceCall,
  type VoiceCallPhase,
  type VoiceTurnCompletedPayload,
} from "@/hooks/use-live-voice-call";
import { useAssistantName } from "@/context/assistant-name-context";
import { resolveAssistantName } from "@/lib/assistant-name";
import { cn } from "@/lib/cn";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { ExecutionTraceStep } from "@/server/jarvis/graph/state";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";

interface LiveCallStageProps {
  messages: ChatMessageRecord[];
  assistantName?: string;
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
  assistantName: assistantNameProp,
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
  const { assistantName: ctxAssistantName } = useAssistantName();
  const displayAssistantName = resolveAssistantName(
    assistantNameProp ?? ctxAssistantName,
  );
  const transcriptRef = useRef<HTMLDivElement>(null);
  const reactorRef = useRef<HTMLDivElement>(null);
  const [interviewMode, setInterviewMode] = useState(false);
  const [scoringBusy, setScoringBusy] = useState(false);
  const [scorecardSummary, setScorecardSummary] = useState<string | null>(null);
  const [latestSteps, setLatestSteps] = useState<ExecutionTraceStep[]>([]);
  const [resolvedMap, setResolvedMap] = useState<
    Record<string, { status: "approved" | "rejected"; at: string }>
  >({});

  useApprovalSync(
    useCallback((evt: ApprovalDecidedEvent) => {
      if (evt.status === "approved" || evt.status === "rejected") {
        setResolvedMap((prev) => ({
          ...prev,
          [evt.proposalId]: {
            status: evt.status as "approved" | "rejected",
            at: evt.resolvedAt || new Date().toISOString(),
          },
        }));
      }
    }, []),
  );

  const handleAmplitudeChange = useCallback((level: number) => {
    reactorRef.current?.style.setProperty("--reactor-level", level.toFixed(3));
  }, []);

  const handleTurnCompleteWithMeta = useCallback(
    (payload: VoiceTurnCompletedPayload) => {
      if (payload.executionSteps && payload.executionSteps.length > 0) {
        setLatestSteps(payload.executionSteps);
      }
      onVoiceTurnComplete?.(payload);
    },
    [onVoiceTurnComplete],
  );

  const voice = useLiveVoiceCall({
    onVoiceTurnComplete: handleTurnCompleteWithMeta,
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
        ? "border-line-strong bg-cd-surface-2 text-ink"
        : statusWord === "MUTED"
          ? "border-danger/40 bg-danger/10 text-danger"
          : "border-arc/50 bg-arc/15 text-arc";

  return (
    <div
      data-testid="live-call-stage"
      className="flex min-h-0 flex-1 flex-col bg-bg/40"
    >
      {/* Voice Stage Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <p className="font-mono text-3xs tracking-widest text-arc uppercase">
            {displayAssistantName} Voice Link
          </p>
          <h2 className="font-display text-lg font-bold tracking-wider text-ink uppercase">
            {interviewMode ? "Mock Interview" : "Live Call"}
          </h2>
          <span
            role="status"
            aria-live="polite"
            data-testid="live-call-status"
            className={cn(
              "inline-block rounded-full border px-2.5 py-0.5 font-mono text-3xs font-bold tracking-widest uppercase",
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
            className="inline-flex rounded-lg border border-line bg-bg p-0.5 font-mono text-3xs"
          >
            <button
              type="button"
              onClick={() => setInterviewMode(false)}
              className={cn(
                "rounded-md px-2 py-1 transition",
                !interviewMode
                  ? "bg-arc/20 font-bold text-arc"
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
                  ? "bg-ink/10 font-bold text-ink"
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
            className="h-7 shrink-0 gap-1 px-2 font-mono text-xs text-mute hover:text-ink"
          >
            <X className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Close</span>
          </Button>
        </div>
      </div>

      {interviewMode && (
        <div className="flex items-center justify-between gap-2 border-b border-line-strong bg-ink/10 px-4 py-1.5 font-mono text-2xs text-ink">
          <span>
            Hands-Free Commute Mock Interview Mode active (1 crisp question at a
            time)
          </span>
          <button
            type="button"
            disabled={scoringBusy}
            onClick={() => void handleFinishWithScorecard()}
            className="rounded-sm border border-line-strong bg-bg px-2.5 py-0.5 text-3xs font-bold text-ink uppercase hover:bg-white/10 disabled:opacity-50"
          >
            {scoringBusy ? "Scoring..." : "End & Scorecard"}
          </button>
        </div>
      )}

      {scorecardSummary && (
        <div className="max-h-40 overflow-y-auto border-b border-emerald/35 bg-emerald/10 px-4 py-2 font-mono text-xs whitespace-pre-wrap text-emerald-200">
          {scorecardSummary}
        </div>
      )}

      {/* Proposal resolution announcement inside Live Call */}
      <div aria-live="polite" className="shrink-0 px-4">
        {proposalFeedback && (
          <p
            role="status"
            className={
              proposalFeedback.tone === "emerald"
                ? "mt-2 rounded-sm border border-emerald/40 bg-emerald/10 px-3 py-1.5 font-mono text-xs text-emerald"
                : "mt-2 rounded-sm border border-danger/40 bg-danger/10 px-3 py-1.5 font-mono text-xs text-danger"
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
        className="max-h-96 min-h-56 flex-1 space-y-4 overflow-y-auto p-4 font-body"
      >
        {messages.length === 0 &&
        phase !== "thinking" &&
        proposals.length === 0 ? (
          <div className="flex flex-col items-center justify-center space-y-1.5 py-10 text-center">
            <p className="font-display text-lg font-bold text-ink uppercase">
              Voice stage active
            </p>
            <p className="max-w-sm font-mono text-2xs/relaxed text-mute">
              Speak naturally to set targets, create habits or tasks, set
              reminders, or ask questions. Tap the orb to send immediately.
            </p>
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const isViaVoice = Boolean(
                (msg.metadata as Record<string, unknown> | null | undefined)
                  ?.viaVoice,
              );
              const stepPills = msg.metadata?.executionTrace?.steps ?? [];
              return msg.role === "user" ? (
                <div key={msg.id} className="flex flex-col items-end">
                  <div className="mb-0.5 flex items-center gap-1.5 px-1">
                    {isViaVoice ? (
                      <Badge className="border-cd-line bg-cd-surface font-mono text-3xs text-cd-muted">
                        via Voice
                      </Badge>
                    ) : null}
                    <span className="font-mono text-3xs font-bold text-ink uppercase">
                      Divyesh
                    </span>
                  </div>
                  <div className="max-w-md rounded-2xl rounded-br-sm border border-line bg-surface px-3.5 py-2 text-xs/relaxed text-ink">
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                </div>
              ) : (
                <div
                  key={msg.id}
                  className="flex flex-col items-center space-y-1.5 py-1 text-center"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-3xs font-bold tracking-widest text-arc uppercase">
                      {displayAssistantName}
                    </span>
                    {isViaVoice ? (
                      <Badge className="border-cd-line bg-cd-surface font-mono text-3xs text-cd-muted">
                        via Voice
                      </Badge>
                    ) : null}
                  </div>
                  {stepPills.length > 0 ? (
                    <div className="flex flex-wrap justify-center gap-1">
                      {stepPills.slice(0, 4).map((st) => (
                        <span
                          key={st.stepId}
                          className="rounded-full border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-3xs text-cd-muted"
                        >
                          {st.title}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <p className="max-w-lg text-sm/relaxed whitespace-pre-wrap text-ink">
                    {msg.content}
                  </p>
                </div>
              );
            })}

            {interimTranscript ? (
              <div className="flex flex-col items-end">
                <span className="mb-0.5 px-1 font-mono text-3xs text-cd-faint uppercase">
                  Listening...
                </span>
                <div className="max-w-md rounded-2xl rounded-br-sm border border-cd-line bg-cd-surface px-3.5 py-2 text-xs/relaxed text-cd-muted italic">
                  {interimTranscript}
                </div>
              </div>
            ) : null}

            {phase === "thinking" && (
              <div
                role="status"
                className="flex flex-col items-center justify-center gap-1.5 py-2 font-mono text-xs text-ink"
              >
                <div className="flex items-center gap-2">
                  <Loader2
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                  <span>{displayAssistantName} is thinking...</span>
                </div>
                {latestSteps.length > 0 ? (
                  <div className="flex flex-wrap justify-center gap-1">
                    {latestSteps.slice(0, 4).map((st) => (
                      <span
                        key={st.stepId}
                        className="rounded-full border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-3xs text-cd-muted"
                      >
                        {st.title}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            )}

            {proposals.length > 0 && (
              <div className="mx-auto max-w-lg space-y-2 pt-2">
                {proposals.map((proposal) => {
                  const synced = resolvedMap[proposal.id];
                  return (
                    <ApprovalCard
                      key={proposal.id}
                      proposal={proposal}
                      channel="voice"
                      compact
                      externalBusy={
                        isProposalPending && resolvingProposalId === proposal.id
                      }
                      resolvedStatus={synced?.status ?? null}
                      resolvedAt={synced?.at ?? null}
                      onDecided={(res) => {
                        if (res.status === "approved") {
                          onApproveProposal?.(proposal);
                        } else {
                          onSkipProposal?.(proposal);
                        }
                      }}
                    />
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Lower-Middle Arc-Reactor Orb & Controls */}
      <div className="flex shrink-0 flex-col items-center gap-3 border-t border-line bg-surface/95 p-4">
        <button
          type="button"
          onClick={triggerPrimaryAction}
          aria-label={
            statusWord === "LISTENING"
              ? "Send spoken turn now"
              : isBusyTurn
                ? `Interrupt ${displayAssistantName} audio`
                : "Resume listening"
          }
          className="group relative cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-arc"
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
              className="arc-reactor-orbit pointer-events-none absolute inset-1.5"
            />
            <div
              aria-hidden="true"
              className={cn(
                "arc-reactor-core relative z-10 flex size-20 items-center justify-center rounded-full border-2 bg-bg/95 transition-colors",
                statusWord === "SPEAKING"
                  ? "border-emerald shadow-[0_0_24px_color-mix(in_oklab,var(--color-emerald)_35%,transparent)]"
                  : statusWord === "THINKING"
                    ? "border-line-strong shadow-[0_0_24px_rgba(233,233,231,0.18)]"
                    : statusWord === "MUTED"
                      ? "border-danger/60"
                      : "border-arc shadow-[0_0_24px_color-mix(in_oklab,var(--color-arc)_35%,transparent)]",
              )}
            >
              <div className="flex size-10 items-center justify-center rounded-full border border-line bg-surface">
                {isMuted || statusWord === "MUTED" ? (
                  <MicOff className="size-4 text-danger" aria-hidden="true" />
                ) : isBusyTurn ? (
                  <Square
                    className="size-3.5 fill-current text-ink"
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
              className="line-clamp-2 w-full max-w-md rounded-lg border border-arc/30 bg-bg/85 px-3 py-1.5 text-center font-mono text-xs text-ink-soft"
            >
              {interimTranscript}
            </p>
          )}

        {errorMessage && (
          <p
            role="alert"
            className="w-full max-w-md rounded-lg border border-danger/40 bg-danger/10 px-3 py-1.5 text-center font-mono text-xs text-danger"
          >
            {errorMessage}
          </p>
        )}

        <div className="flex w-full max-w-md flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={toggleMute}
            className={cn(
              "h-9 gap-1.5 border px-3 font-mono text-xs",
              isMuted
                ? "border-line-strong bg-cd-surface-2 text-ink"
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
            className="h-9 gap-1.5 border border-line px-3 font-mono text-xs text-ink-soft hover:border-ink/40 hover:text-ink"
          >
            <Square className="size-3" aria-hidden="true" />
            {phase === "listening" ? "Send" : "Interrupt"}
          </Button>

          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={handleCloseStage}
            className="h-9 gap-1.5 border border-danger/50 bg-danger/15 px-3 font-mono text-xs font-bold text-danger hover:bg-danger hover:text-bg"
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
                className="jarvis-select h-9 rounded-lg border border-line bg-bg px-2.5 font-mono text-2xs text-ink-body focus-visible:outline-2 focus-visible:outline-arc disabled:opacity-60"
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

export { LiveCallStage as LiveCallDrawer, LiveCallStage as LiveCallStageV2 };

interface LiveCallStageV3Props extends LiveCallStageProps {
  compactDocked?: boolean;
}

/** v15 wrapper: Classic | Gemini Live | Kokoro selector + cost badge + mini dock pill. */
export function LiveCallStageV3({
  compactDocked = false,
  ...props
}: LiveCallStageV3Props) {
  const [engine, setEngine] = useState<
    "classic" | "gemini_live" | "local_kokoro"
  >("classic");
  if (compactDocked) {
    return (
      <div className="z-live-call bg-cd-surface-1 fixed top-4 right-4 flex items-center gap-2 rounded-sm border border-line px-3 py-2 text-3xs tracking-wide uppercase shadow-sm">
        <span className="bg-cd-ink size-2 animate-pulse rounded-full" />
        Voice · {engine}
        <button
          type="button"
          className="border-l border-line pl-2"
          onClick={props.onClose}
        >
          End
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-2 py-1">
        <div className="flex gap-1 text-3xs tracking-wide uppercase">
          {(
            [
              ["classic", "Classic"],
              ["gemini_live", "Gemini Live"],
              ["local_kokoro", "Kokoro · Free"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={
                engine === id
                  ? "bg-cd-ink rounded-sm px-2 py-1 text-cd-bg"
                  : "rounded-sm border border-line px-2 py-1 text-cd-muted"
              }
              onClick={() => setEngine(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <Badge className="font-mono text-3xs uppercase">
          {engine === "gemini_live"
            ? "LIVE"
            : engine === "local_kokoro"
              ? "$0"
              : "CLASSIC"}
        </Badge>
      </div>
      <LiveCallStage {...props} />
    </div>
  );
}
