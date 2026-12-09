/**
 * @file CommandChatV9.tsx
 * @description Command Deck v9 Chat workspace (`/admin/chat`):
 *              - Clean single-row top bar (`Chat`, `Live call`, `Clear`, `Context` toggle).
 *              - Centered `720px` conversation thread with quick prompt empty state,
 *                flat user/assistant message typography, interactive ActionChips &
 *                structured askUser option buttons, collapsed-by-default `TraceDisclosure`,
 *                inline monochrome proposal Approve/Skip cards, and Live Call voice stage.
 *              - Docked auto-growing composer with full visible placeholder and Enter submit.
 *              - Collapsible right `ChatContextDrawer` backed by canonical `StateQueryService`.
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Clock,
  CornerDownLeft,
  ExternalLink,
  Loader2,
  PanelRight,
  PhoneCall,
  Trash2,
  X,
} from "lucide-react";
import { BrowserSessionPanel } from "@/components/admin/browser/BrowserSessionPanel";
import { PlacesResultsTable } from "@/components/admin/browser/PlacesResultsTable";
import { ChatContextDrawer } from "@/components/admin/chat/ChatContextDrawer";
import { AssistantMarkdown } from "@/components/admin/jarvis/assistant-markdown";
import { LiveCallStage } from "@/components/admin/jarvis/live-call-drawer";
import { MessageFeedbackControls } from "@/components/admin/jarvis/message-feedback-controls";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TraceDisclosure } from "@/components/ui/trace-disclosure";
import { useToast } from "@/components/ui/toast";
import { useMountedNowMs } from "@/hooks/use-mounted-now-ms";
import type { VoiceTurnCompletedPayload } from "@/hooks/use-live-voice-call";
import { useAssistantName } from "@/context/assistant-name-context";
import { resolveAssistantName } from "@/lib/assistant-name";
import { cn } from "@/lib/cn";
import { formatProposalExpiryHint } from "@/lib/ist-format";
import { clearTestChatAction } from "@/server/actions/jarvis.actions";
import {
  approveProposalAction,
  getPendingProposalsAction,
  rejectProposalAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { PlacesSearchPayload } from "@/server/jarvis/places/places-service";
import {
  sanitizeActionChips,
  type ActionChip,
} from "@/server/jarvis/formatters/outbound-formatter";
import type { RouteTrace } from "@/server/jarvis/graph/state";
import type {
  JarvisProposalRecord,
  MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

interface CommandChatV9Props {
  initialMessages: ChatMessageRecord[];
  initialProposals: JarvisProposalRecord[];
  initialSummary: StateSummaryPayload | null;
  initialPrompt?: string;
  welcomeMode?: boolean;
  preferredAddress?: string;
  assistantName?: string;
}

interface TurnTelemetryMeta {
  latencyMs?: number;
  provider?: string;
  model?: string;
  toolNames?: string[];
}

interface QuickChipUiState {
  loading?: boolean;
  settled?: ActionChip;
  statusLabel?: string;
  error?: string;
}

const QUICK_PROMPTS = [
  "With complete details, with the task name, what and all we have.",
  "What tasks are due today?",
  "How are my habits looking today?",
  "Review my loan payoff and monthly spend.",
] as const;

const WELCOME_STARTERS = [
  "Summarize my compiled profile and 90-day goals.",
  "What tasks and calendar events are on deck today?",
  "Check my connected Google Workspace status.",
  "Help me plan today's deep work block.",
] as const;

export function CommandChatV9({
  initialMessages,
  initialProposals,
  initialSummary,
  initialPrompt = "",
  welcomeMode = false,
  preferredAddress = "Boss",
  assistantName: assistantNameProp,
}: CommandChatV9Props) {
  const { assistantName: ctxAssistantName } = useAssistantName();
  const activeAssistantName = resolveAssistantName(
    assistantNameProp ?? ctxAssistantName,
  );
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const nowMs = useMountedNowMs();

  const [messages, setMessages] = useState<ChatMessageRecord[]>(
    Array.isArray(initialMessages) ? initialMessages : [],
  );
  const [proposals, setProposals] = useState<JarvisProposalRecord[]>(
    Array.isArray(initialProposals) ? initialProposals : [],
  );
  const [inputText, setInputText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingReply, setStreamingReply] = useState("");
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [liveTools, setLiveTools] = useState<string[]>([]);
  const [telemetryByMsgId, setTelemetryByMsgId] = useState<
    Record<string, TurnTelemetryMeta>
  >({});
  const [quickChipState, setQuickChipState] = useState<
    Record<string, QuickChipUiState>
  >({});
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [isLiveCallOpen, setIsLiveCallOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showWelcomeBanner, setShowWelcomeBanner] = useState(welcomeMode);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const autoPromptDispatchedRef = useRef(false);

  // Open Context panel cleanly on wide screens (xl >= 1280) after mount without SSR drift
  useEffect(() => {
    if (window.innerWidth >= 1280) {
      setContextOpen(true);
    }
  }, []);

  // Strip `?welcome=1` cleanly from URL while preserving banner visibility
  useEffect(() => {
    if (!welcomeMode) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("welcome")) {
      url.searchParams.delete("welcome");
      window.history.replaceState({}, "", url.pathname + url.search);
    }
  }, [welcomeMode]);

  // Keep transcript scrolled cleanly to latest activity
  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingReply, proposals.length]);

  // Auto-grow composer height up to 160px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(44, el.scrollHeight))}px`;
  }, [inputText]);

  const invalidateState = useCallback(
    (domains?: MutatedDomain[]) => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
      if (domains && domains.length > 0) {
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains },
          }),
        );
      }
    },
    [queryClient],
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const clean = rawText.trim();
      if (!clean || isStreaming) return;

      setErrorMessage(null);
      setInputText("");
      setIsStreaming(true);
      setStreamingReply("");
      setStreamingStatus("Routing...");
      setLiveTools([]);

      const userTempId = `user_${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: userTempId,
          role: "user",
          content: clean,
          createdAt: new Date(),
        },
      ]);

      const turnStart = performance.now();
      const controller = new AbortController();
      abortRef.current = controller;
      const seenTools: string[] = [];
      let doneReceived = false;
      let errorReceived = false;
      let streamedText = "";

      const buildRetryChip = (): ActionChip => ({
        id: `retry_turn:${Date.now()}`,
        kind: "retry_turn",
        label: "Retry",
        retryPrompt: clean.slice(0, 500),
      });

      const appendFallbackAssistantMessage = (
        content: string,
        rawChips?: unknown,
        idPrefix = "assistant_fallback",
      ) => {
        const validChips = sanitizeActionChips(rawChips);
        const actionChips: ActionChip[] =
          validChips.length > 0 ? validChips : [buildRetryChip()];
        setMessages((prev) => [
          ...prev,
          {
            id: `${idPrefix}_${Date.now()}`,
            role: "assistant",
            content,
            metadata: { actionChips },
            createdAt: new Date(),
          },
        ]);
      };

      try {
        const res = await fetch("/api/jarvis/chat", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: clean }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error || "Chat request failed.");
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const handleSseEvent = (block: string) => {
          const lines = block.split("\n");
          let eventType = "message";
          const dataParts: string[] = [];

          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataParts.push(line.slice(5).trim());
            }
          }
          if (dataParts.length === 0) return;

          let data: Record<string, unknown>;
          try {
            data = JSON.parse(dataParts.join("\n")) as Record<string, unknown>;
          } catch {
            return;
          }

          if (eventType === "plan_created") {
            const count = Array.isArray(data.tasks) ? data.tasks.length : 1;
            setStreamingStatus(
              data.entry === "state_query"
                ? "Querying state..."
                : count > 1
                  ? `Running ${count} specialists...`
                  : `${activeAssistantName} is thinking...`,
            );
            return;
          }

          if (eventType === "agent_start" && typeof data.agent === "string") {
            setStreamingStatus(`${data.agent.replace(/Agent$/, "")}...`);
            return;
          }

          if (eventType === "tool_start" && typeof data.name === "string") {
            seenTools.push(data.name);
            setLiveTools([...seenTools]);
            setStreamingStatus(`Running ${data.name}...`);
            return;
          }

          if (eventType === "token" && typeof data.delta === "string") {
            streamedText += data.delta;
            setStreamingReply(streamedText);
            return;
          }

          if (eventType === "mutated_domains") {
            const domains = Array.isArray(data.domains)
              ? (data.domains as MutatedDomain[])
              : [];
            invalidateState(domains);
            return;
          }

          if (eventType === "done") {
            doneReceived = true;
            const rawReply = typeof data.reply === "string" ? data.reply : "";
            const assistantId =
              typeof data.assistantMessageId === "string"
                ? data.assistantMessageId
                : typeof data.messageId === "string"
                  ? data.messageId
                  : `assistant_${Date.now()}`;
            const routeTrace =
              data.routeTrace &&
              typeof data.routeTrace === "object" &&
              (data.routeTrace as RouteTrace).mode === "auto"
                ? (data.routeTrace as RouteTrace)
                : undefined;
            const actionChips = sanitizeActionChips(data.actionChips);
            const places =
              data.places &&
              typeof data.places === "object" &&
              "status" in (data.places as object)
                ? (data.places as PlacesSearchPayload)
                : undefined;
            const pendingQ = data.pendingQuestion as {
              question?: string;
              options?: string[];
              topic?: string;
            } | null;
            const hasQuestion =
              pendingQ &&
              typeof pendingQ.question === "string" &&
              Array.isArray(pendingQ.options);

            const emptyFallbackTriggered =
              !rawReply.trim() && !streamedText.trim() && !hasQuestion;
            const reply = rawReply.trim()
              ? rawReply
              : streamedText.trim() ||
                (hasQuestion
                  ? pendingQ.question!
                  : "No response text was returned for that turn. Click Retry to run it again.");

            if (emptyFallbackTriggered && actionChips.length === 0) {
              actionChips.push(buildRetryChip());
            }

            const finalized: ChatMessageRecord = {
              id: assistantId,
              role: "assistant",
              content: reply,
              metadata:
                hasQuestion || routeTrace || actionChips.length > 0 || places
                  ? {
                      ...(hasQuestion
                        ? {
                            question: {
                              text: pendingQ.question!,
                              options: pendingQ.options!,
                              topic: pendingQ.topic,
                            },
                          }
                        : {}),
                      ...(routeTrace ? { route: routeTrace } : {}),
                      ...(actionChips.length > 0 ? { actionChips } : {}),
                      ...(places ? { places } : {}),
                    }
                  : null,
              createdAt: new Date(),
            };

            const elapsed =
              typeof data.latencyMs === "number" && data.latencyMs > 0
                ? data.latencyMs
                : Math.round(performance.now() - turnStart);

            setTelemetryByMsgId((prev) => ({
              ...prev,
              [assistantId]: {
                latencyMs: elapsed,
                provider:
                  typeof data.provider === "string" ? data.provider : undefined,
                model: typeof data.model === "string" ? data.model : undefined,
                toolNames: seenTools.length > 0 ? [...seenTools] : undefined,
              },
            }));

            setMessages((prev) => [...prev, finalized]);
            setStreamingReply("");
            setStreamingStatus(null);
            setLiveTools([]);

            if (Array.isArray(data.pendingProposals)) {
              setProposals(data.pendingProposals as JarvisProposalRecord[]);
            } else {
              const created = Array.isArray(data.createdProposals)
                ? data.createdProposals
                : Array.isArray(data.proposals)
                  ? data.proposals
                  : [];
              if (created.length > 0) {
                getPendingProposalsAction()
                  .then((pRes) => {
                    if (pRes.success && pRes.proposals) {
                      setProposals(pRes.proposals);
                    }
                  })
                  .catch(() => {});
              }
            }

            const doneDomains = Array.isArray(data.mutatedDomains)
              ? (data.mutatedDomains as MutatedDomain[])
              : [];
            invalidateState(doneDomains);
            return;
          }

          if (eventType === "error") {
            errorReceived = true;
            const errMsg =
              typeof data.message === "string" && data.message.trim()
                ? data.message.trim()
                : `${activeAssistantName} encountered an error.`;
            const combined = streamedText.trim()
              ? `${streamedText.trim()}\n\n---\n\n${errMsg}`
              : errMsg;
            setStreamingReply("");
            setErrorMessage(null);
            appendFallbackAssistantMessage(
              combined,
              data.actionChips,
              "assistant_error",
            );
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let splitIdx = buffer.indexOf("\n\n");
          while (splitIdx !== -1) {
            const block = buffer.slice(0, splitIdx).trim();
            buffer = buffer.slice(splitIdx + 2);
            if (block) handleSseEvent(block);
            splitIdx = buffer.indexOf("\n\n");
          }
        }

        if (buffer.trim()) {
          handleSseEvent(buffer.trim());
        }

        if (!doneReceived && !errorReceived) {
          setStreamingReply("");
          if (streamedText.trim()) {
            appendFallbackAssistantMessage(
              streamedText.trim(),
              undefined,
              "assistant_partial",
            );
          } else {
            appendFallbackAssistantMessage(
              "The response stream ended before finishing. Click Retry to run it again.",
              undefined,
              "assistant_dropped",
            );
          }
        }
      } catch (err) {
        setStreamingReply("");
        if ((err as { name?: string })?.name !== "AbortError") {
          const errMsg =
            err instanceof Error ? err.message : "Failed sending message.";
          if (!doneReceived && !errorReceived) {
            appendFallbackAssistantMessage(
              streamedText.trim()
                ? `${streamedText.trim()}\n\n---\n\n${errMsg}`
                : errMsg,
              undefined,
              "assistant_net_error",
            );
          } else {
            setErrorMessage(errMsg);
          }
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
        setStreamingStatus(null);
        setLiveTools([]);
      }
    },
    [activeAssistantName, invalidateState, isStreaming],
  );

  // Auto-submit `?prompt=...` once when navigated from Today's inline command bar
  useEffect(() => {
    const clean = initialPrompt.trim();
    if (!clean || autoPromptDispatchedRef.current) return;
    autoPromptDispatchedRef.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("prompt");
    window.history.replaceState({}, "", url.pathname + url.search);
    void sendMessage(clean);
  }, [initialPrompt, sendMessage]);

  async function handleQuickChip(
    messageId: string,
    slotChipId: string,
    chip: ActionChip,
  ) {
    if (chip.kind === "gmail_open_draft") return;
    if (chip.kind === "retry_turn") {
      await sendMessage(chip.retryPrompt);
      return;
    }
    const key = `${messageId}:${slotChipId}`;
    setQuickChipState((prev) => ({
      ...prev,
      [key]: { ...prev[key], loading: true, error: undefined },
    }));

    let payload: Record<string, unknown>;
    if (chip.kind === "task_complete" || chip.kind === "task_not_done") {
      payload = { kind: chip.kind, taskId: chip.taskId };
    } else if (chip.kind === "habit_mark" || chip.kind === "habit_unmark") {
      payload = { kind: chip.kind, habitName: chip.habitName, date: chip.date };
    } else if (
      chip.kind === "proposal_approve" ||
      chip.kind === "proposal_reject"
    ) {
      payload = { kind: chip.kind, proposalId: chip.proposalId };
    } else {
      return;
    }

    try {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        deduped?: boolean;
        statusLabel?: string;
        nextChip?: ActionChip;
        mutatedDomains?: MutatedDomain[];
        error?: string;
      } | null;

      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || "Quick action failed.");
      }

      setQuickChipState((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          settled: json.nextChip ?? chip,
          statusLabel: json.nextChip
            ? json.nextChip.label
            : (json.statusLabel ?? "Updated."),
        },
      }));
      invalidateState(json.mutatedDomains);
      if (chip.kind === "proposal_approve" || chip.kind === "proposal_reject") {
        setProposals((prev) => prev.filter((p) => p.id !== chip.proposalId));
      }
    } catch (err) {
      setQuickChipState((prev) => ({
        ...prev,
        [key]: {
          ...prev[key],
          loading: false,
          error: err instanceof Error ? err.message : "Failed",
        },
      }));
      pushToast({
        title: "Action failed",
        description: err instanceof Error ? err.message : "Retry in a moment.",
        tone: "bad",
      });
    }
  }

  async function handleApproveProposal(proposal: JarvisProposalRecord) {
    setBusyProposalId(proposal.id);
    try {
      const res = await approveProposalAction(proposal.id);
      if (!res.success) {
        throw new Error(res.error || "Approval failed.");
      }
      setProposals((prev) => prev.filter((p) => p.id !== proposal.id));
      invalidateState(res.mutatedDomains as MutatedDomain[] | undefined);
      pushToast({
        title: "Proposal approved",
        description: proposal.summary,
        tone: "ok",
      });
    } catch (err) {
      pushToast({
        title: "Could not approve",
        description: err instanceof Error ? err.message : "Approval failed.",
        tone: "bad",
      });
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleSkipProposal(proposal: JarvisProposalRecord) {
    setBusyProposalId(proposal.id);
    try {
      const res = await rejectProposalAction(proposal.id);
      if (!res.success) {
        throw new Error(res.error || "Could not dismiss proposal.");
      }
      setProposals((prev) => prev.filter((p) => p.id !== proposal.id));
      pushToast({
        title: "Proposal skipped",
        description: proposal.summary,
      });
    } catch (err) {
      pushToast({
        title: "Action failed",
        description: err instanceof Error ? err.message : "Skip failed.",
        tone: "bad",
      });
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleClearTranscript() {
    setIsClearing(true);
    try {
      const res = await clearTestChatAction();
      if (res.success) {
        setMessages([]);
        setTelemetryByMsgId({});
        pushToast({ title: "Transcript cleared" });
      }
    } catch {
      pushToast({ title: "Failed to clear chat", tone: "bad" });
    } finally {
      setIsClearing(false);
    }
  }

  function handleVoiceTurnComplete(payload: VoiceTurnCompletedPayload) {
    setMessages((prev) => [
      ...prev,
      {
        id: `voice_u_${Date.now()}`,
        role: "user",
        content: payload.userTranscript,
        createdAt: new Date(),
      },
      {
        id: payload.assistantMessageId || `voice_a_${Date.now()}`,
        role: "assistant",
        content: payload.assistantReply,
        createdAt: new Date(),
      },
    ]);
    invalidateState(payload.mutatedDomains);
    if (payload.hasProposals || payload.proposalsChanged) {
      getPendingProposalsAction()
        .then((pRes) => {
          if (pRes.success && pRes.proposals) {
            setProposals(pRes.proposals);
          }
        })
        .catch(() => {});
    }
  }

  const lastMessageId = messages[messages.length - 1]?.id;

  return (
    <div className="flex size-full overflow-hidden bg-cd-bg">
      {/* Main Centered Thread + Composer Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Clean Single-Row Chat Header */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-cd-line px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="text-sm font-semibold tracking-tight text-cd-text">
              {activeAssistantName} Chat
            </h1>
            {isStreaming && streamingStatus ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-cd-text">
                <Loader2 className="size-3 animate-spin" />
                {streamingStatus}
              </span>
            ) : proposals.length > 0 ? (
              <Badge tone="signal" dot className="font-mono tabular-nums">
                {proposals.length} pending
              </Badge>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={isLiveCallOpen ? "signal" : "outline"}
              data-testid="live-call-trigger"
              onClick={() => setIsLiveCallOpen((v) => !v)}
            >
              <PhoneCall className="size-3.5" />
              <span className="hidden sm:inline">
                {isLiveCallOpen ? "Exit call" : "Live call"}
              </span>
            </Button>

            {messages.length > 0 && !isLiveCallOpen ? (
              <ConfirmDialog
                title="Clear conversation?"
                description="This removes visible chat messages cleanly while preserving long-term facts in Brain."
                onConfirm={() => void handleClearTranscript()}
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isClearing}
                    aria-label="Clear chat transcript"
                  >
                    <Trash2 className="size-3.5" />
                    <span className="hidden sm:inline">Clear</span>
                  </Button>
                }
              />
            ) : null}

            <Button
              type="button"
              size="sm"
              variant={contextOpen ? "default" : "ghost"}
              onClick={() => setContextOpen((v) => !v)}
              aria-expanded={contextOpen}
              aria-label="Toggle workspace context drawer"
            >
              <PanelRight className="size-3.5" />
              <span className="hidden sm:inline">Context</span>
            </Button>
          </div>
        </header>

        {/* Live Voice Call Stage OR Centered Transcript */}
        {isLiveCallOpen ? (
          <div className="flex-1 overflow-hidden">
            <LiveCallStage
              messages={messages}
              assistantName={activeAssistantName}
              proposals={proposals}
              onClose={() => setIsLiveCallOpen(false)}
              onVoiceTurnComplete={handleVoiceTurnComplete}
              latestAssistantReply={
                [...messages].reverse().find((m) => m.role === "assistant")
                  ?.content
              }
              onApproveProposal={(p) => void handleApproveProposal(p)}
              onSkipProposal={(p) => void handleSkipProposal(p)}
              isProposalPending={busyProposalId !== null}
              resolvingProposalId={busyProposalId}
            />
          </div>
        ) : (
          <>
            {/* Centered 720px Scrollable Transcript */}
            <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
              <div className="mx-auto flex w-full max-w-thread flex-col gap-6">
                <BrowserSessionPanel />
                {showWelcomeBanner && messages.length > 0 ? (
                  <div className="space-y-3 rounded-xl border border-cd-line-strong bg-cd-surface p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
                          Brain Compiled · Command Deck Ready
                        </p>
                        <h2 className="mt-1 text-base font-semibold text-cd-text">
                          Welcome, {preferredAddress}. {activeAssistantName} is
                          calibrated to your operating rules.
                        </h2>
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss welcome banner"
                        onClick={() => setShowWelcomeBanner(false)}
                        className="cursor-pointer rounded-sm p-1 text-cd-faint hover:text-cd-text"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {WELCOME_STARTERS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => {
                            setShowWelcomeBanner(false);
                            void sendMessage(prompt);
                          }}
                          className="cursor-pointer rounded-full border border-cd-line-strong bg-cd-bg px-3 py-1 text-xs text-cd-text transition-colors hover:border-cd-text"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {messages.length === 0 && !isStreaming ? (
                  <div className="space-y-6 py-12 text-center">
                    <div className="space-y-2">
                      <p className="font-mono text-2xs tracking-eyebrow text-cd-faint uppercase">
                        {showWelcomeBanner
                          ? "Brain Compiled · Command Deck Ready"
                          : `${activeAssistantName} Command Chat`}
                      </p>
                      <h2 className="font-serif-editorial text-3xl text-cd-text sm:text-4xl">
                        {showWelcomeBanner
                          ? `Ready when you are, ${preferredAddress}.`
                          : "How can I help right now?"}
                      </h2>
                      <p className="mx-auto max-w-md text-xs text-cd-muted">
                        {showWelcomeBanner
                          ? "Your persona rules, goals, schedule windows, and master dossier are live. Pick a starter below or issue any command."
                          : "State questions run directly against SQL for zero-hallucination counts. Writes and money changes pause for confirmation."}
                      </p>
                    </div>

                    <div className="flex flex-wrap justify-center gap-2">
                      {(showWelcomeBanner
                        ? WELCOME_STARTERS
                        : QUICK_PROMPTS
                      ).map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => {
                            setShowWelcomeBanner(false);
                            void sendMessage(prompt);
                          }}
                          className="cursor-pointer rounded-full border border-cd-line bg-cd-surface px-3.5 py-1.5 text-xs text-cd-muted transition-colors hover:border-cd-line-strong hover:text-cd-text"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {messages.map((msg) => {
                  const isUser = msg.role === "user";
                  if (isUser) {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl border border-cd-line bg-cd-surface-2 px-4 py-2.5 text-sm/relaxed whitespace-pre-wrap text-cd-text">
                          {msg.content}
                        </div>
                      </div>
                    );
                  }

                  const route = msg.metadata?.route;
                  const chips = sanitizeActionChips(msg.metadata?.actionChips);
                  const question = msg.metadata?.question;
                  const isOpenQuestion =
                    Boolean(question && !question.answeredAt) &&
                    msg.id === lastMessageId;
                  const meta = telemetryByMsgId[msg.id];
                  const primaryAgentLabel =
                    route?.agents?.[0]?.agent ??
                    (route?.entry === "state_query" ? "OpsAgent" : undefined);

                  return (
                    <article key={msg.id} className="space-y-2.5">
                      <div className="text-sm/relaxed text-cd-text">
                        <AssistantMarkdown content={msg.content ?? ""} />
                      </div>
                      {msg.metadata?.places ? (
                        <PlacesResultsTable payload={msg.metadata.places} />
                      ) : null}

                      {/* Structured askUser Question Pills */}
                      {isOpenQuestion && question ? (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {question.options.map((opt) => (
                            <Button
                              key={opt}
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isStreaming}
                              onClick={() => void sendMessage(opt)}
                            >
                              {opt}
                            </Button>
                          ))}
                        </div>
                      ) : null}

                      {/* Interactive ActionChips */}
                      {chips.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {chips.map((initialChip) => {
                            const slotKey = `${msg.id}:${initialChip.id}`;
                            const state = quickChipState[slotKey];
                            const chip = state?.settled ?? initialChip;

                            if (chip.kind === "gmail_open_draft") {
                              return (
                                <a
                                  key={chip.id}
                                  href={chip.draftUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-full border border-cd-line-strong bg-cd-surface px-3 py-1 text-xs text-cd-text hover:border-cd-muted"
                                >
                                  <span>{chip.label}</span>
                                  <ExternalLink className="size-3" />
                                </a>
                              );
                            }

                            const isToggleableChip =
                              chip.kind === "task_complete" ||
                              chip.kind === "task_not_done" ||
                              chip.kind === "habit_mark" ||
                              chip.kind === "habit_unmark";

                            return (
                              <button
                                key={initialChip.id}
                                type="button"
                                disabled={
                                  Boolean(state?.loading) ||
                                  (!isToggleableChip && Boolean(state?.settled))
                                }
                                onClick={() =>
                                  void handleQuickChip(
                                    msg.id,
                                    initialChip.id,
                                    chip,
                                  )
                                }
                                className={cn(
                                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors disabled:cursor-default",
                                  state?.settled
                                    ? "border-cd-ok/40 bg-cd-ok/10 text-cd-ok hover:bg-cd-ok/20"
                                    : state?.error
                                      ? "border-cd-bad/40 text-cd-bad"
                                      : "border-cd-line-strong bg-cd-surface text-cd-text hover:bg-cd-surface-2",
                                )}
                              >
                                {state?.loading ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : state?.settled ? (
                                  <Check className="size-3" />
                                ) : null}
                                <span>
                                  {isToggleableChip && state?.settled
                                    ? chip.label
                                    : (state?.statusLabel ?? chip.label)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {/* Collapsed Trace Disclosure + Feedback Controls */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <TraceDisclosure
                          route={route}
                          latencyMs={meta?.latencyMs}
                          provider={meta?.provider}
                          model={meta?.model}
                          toolNames={meta?.toolNames}
                        />
                        {!msg.id.startsWith("voice_a_") ? (
                          <MessageFeedbackControls
                            messageId={msg.id}
                            routeAgentLabel={primaryAgentLabel}
                            assistantName={activeAssistantName}
                          />
                        ) : null}
                      </div>
                    </article>
                  );
                })}

                {/* Active SSE Streaming Preview */}
                {isStreaming ? (
                  <div className="space-y-2">
                    {liveTools.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {liveTools.map((t, idx) => (
                          <span
                            key={`${t}-${idx}`}
                            className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-2xs text-cd-muted"
                          >
                            <Loader2 className="size-2.5 animate-spin text-cd-text" />
                            {t}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {streamingReply ? (
                      <div className="text-sm/relaxed text-cd-text">
                        <AssistantMarkdown content={streamingReply} />
                      </div>
                    ) : (
                      <p className="font-mono text-xs text-cd-faint">
                        {streamingStatus ||
                          `${activeAssistantName} is thinking...`}
                      </p>
                    )}
                  </div>
                ) : null}

                {/* Error Notice */}
                {errorMessage ? (
                  <div className="rounded-xl border border-cd-bad/45 bg-cd-bad/10 px-4 py-3 text-xs text-cd-bad">
                    {errorMessage}
                  </div>
                ) : null}

                {/* Inline Pending Proposals */}
                {proposals.length > 0 ? (
                  <div className="space-y-2.5 pt-1">
                    {proposals.map((proposal) => {
                      const isBusy = busyProposalId === proposal.id;
                      const expiry = formatProposalExpiryHint(
                        proposal.expiresAt,
                        nowMs,
                      );
                      return (
                        <div
                          key={proposal.id}
                          className="space-y-3 rounded-xl border border-cd-line-strong bg-cd-surface-2 p-4"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-3xs tracking-label text-cd-text uppercase">
                              Approval required ·{" "}
                              {proposal.kind.replace(/_/g, " ")}
                            </span>
                            {expiry ? (
                              <span className="inline-flex items-center gap-1 font-mono text-2xs text-cd-faint">
                                <Clock className="size-3" />
                                {expiry}
                              </span>
                            ) : null}
                          </div>

                          <p className="text-compact font-medium text-cd-text">
                            {proposal.summary}
                          </p>

                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              disabled={isBusy}
                              aria-label={`Approve proposal: ${proposal.summary}`}
                              onClick={() =>
                                void handleApproveProposal(proposal)
                              }
                            >
                              <Check className="size-3.5" />
                              {isBusy ? "Approving..." : "Approve"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isBusy}
                              aria-label={`Skip proposal: ${proposal.summary}`}
                              onClick={() => void handleSkipProposal(proposal)}
                            >
                              <X className="size-3.5" />
                              {isBusy ? "Skipping..." : "Skip"}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <div ref={threadEndRef} />
              </div>
            </div>

            {/* Docked Bottom Composer */}
            <div className="shrink-0 border-t border-cd-line bg-cd-bg px-4 py-3 sm:px-6">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage(inputText);
                }}
                className="mx-auto flex w-full max-w-thread flex-col gap-2 rounded-2xl border border-cd-line-strong bg-cd-surface p-2.5 focus-within:border-cd-muted"
              >
                <label htmlFor="v9-chat-composer" className="sr-only">
                  Message {activeAssistantName}
                </label>
                <textarea
                  ref={textareaRef}
                  id="v9-chat-composer"
                  rows={1}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.nativeEvent.isComposing ||
                      e.nativeEvent.keyCode === 229
                    ) {
                      return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendMessage(inputText);
                    }
                  }}
                  disabled={isStreaming}
                  placeholder={`Ask ${activeAssistantName}, log work, or approve a pending proposal...`}
                  className="max-h-[160px] min-h-11 w-full resize-none bg-transparent px-1.5 py-1 text-compact/relaxed text-cd-text placeholder:text-cd-faint focus:outline-hidden"
                />

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setIsLiveCallOpen(true)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-cd-muted transition-colors hover:bg-cd-surface-2 hover:text-cd-text"
                  >
                    <PhoneCall className="size-3.5" />
                    <span>Live call</span>
                  </button>

                  <div className="flex items-center gap-2">
                    {isStreaming ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => abortRef.current?.abort()}
                      >
                        Stop
                      </Button>
                    ) : null}
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={isStreaming || !inputText.trim()}
                    >
                      <span>{isStreaming ? "Streaming..." : "Send"}</span>
                      <CornerDownLeft className="size-3" />
                    </Button>
                  </div>
                </div>
              </form>
            </div>
          </>
        )}
      </div>

      {/* Collapsible Right Context Drawer */}
      <ChatContextDrawer
        open={contextOpen}
        onClose={() => setContextOpen(false)}
        initialSummary={initialSummary}
        pendingProposals={proposals}
        onPromptSelect={(p) => {
          void sendMessage(p);
        }}
      />
    </div>
  );
}
