"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  Loader2,
  Monitor,
  PanelRight,
  PhoneCall,
  Trash2,
  X,
} from "lucide-react";
import { ChatDockV10 } from "./ChatDockV10";
import { ChatMessageV10 } from "./ChatMessageV10";
import { ComposerV10 } from "./ComposerV10";
import { LiveCallStage } from "@/components/admin/jarvis/live-call-drawer";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import {
  type ApprovalDecidedEvent,
  useApprovalSync,
} from "@/hooks/use-approval-sync";
import type { VoiceTurnCompletedPayload } from "@/hooks/use-live-voice-call";
import { useAssistantName } from "@/context/assistant-name-context";
import { resolveAssistantName } from "@/lib/assistant-name";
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
import type {
  ExecutionTracePayload,
  ExecutionTraceStep,
  RouteTrace,
} from "@/server/jarvis/graph/state";
import type {
  JarvisProposalRecord,
  MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import type { LiveBrowserSessionView } from "@/components/admin/browser/LiveBrowserDock";

interface CommandChatV10Props {
  initialMessages: ChatMessageRecord[];
  initialProposals: JarvisProposalRecord[];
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

interface ErrorDiagnosticPayload {
  code: string;
  title: string;
  explanation: string;
  remediationAction?: {
    label: string;
    type: "open_external" | "navigate" | "retry";
    url?: string;
    route?: string;
    retryPrompt?: string;
  };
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

interface SpeechRecognitionLike {
  lang: string;
  onresult:
    | ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void)
    | null;
  start: () => void;
}

export function CommandChatV10({
  initialMessages,
  initialProposals,
  initialPrompt = "",
  welcomeMode = false,
  preferredAddress = "Boss",
  assistantName: assistantNameProp,
}: CommandChatV10Props) {
  const { assistantName: ctxAssistantName } = useAssistantName();
  const activeAssistantName = resolveAssistantName(
    assistantNameProp ?? ctxAssistantName,
  );
  const router = useRouter();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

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
  const [_liveTools, setLiveTools] = useState<string[]>([]);
  const [liveTraceSteps, setLiveTraceSteps] = useState<ExecutionTraceStep[]>(
    [],
  );
  const [telemetryByMsgId, setTelemetryByMsgId] = useState<
    Record<string, TurnTelemetryMeta>
  >({});
  const [diagnosticByMsgId, setDiagnosticByMsgId] = useState<
    Record<string, ErrorDiagnosticPayload>
  >({});
  const [_quickChipState, setQuickChipState] = useState<
    Record<string, QuickChipUiState>
  >({});
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [isLiveCallOpen, setIsLiveCallOpen] = useState(false);
  const [rightPaneMode, setRightPaneMode] = useState<
    "closed" | "context" | "browser"
  >("closed");
  const [activeBrowserSession, setActiveBrowserSession] =
    useState<LiveBrowserSessionView | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [_errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showWelcomeBanner, setShowWelcomeBanner] = useState(welcomeMode);
  const [dockOpen, setDockOpen] = useState(true);
  const [activeDockTab, setActiveDockTab] = useState<"context" | "browser">(
    "context",
  );

  const threadEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const autoPromptDispatchedRef = useRef(false);

  // Open Context panel cleanly on wide screens (xl >= 1280) and hydrate active browser session
  useEffect(() => {
    if (window.innerWidth >= 1280) {
      setRightPaneMode((prev) => (prev === "closed" ? "context" : prev));
      setDockOpen(true);
    }
    void fetch("/api/jarvis/browser/sessions?active=1", {
      credentials: "include",
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { sessions?: LiveBrowserSessionView[] } | null) => {
        const first = data?.sessions?.[0];
        if (first) {
          setActiveBrowserSession(first);
          setRightPaneMode("browser");
          setDockOpen(true);
          setActiveDockTab("browser");
        }
      })
      .catch(() => {});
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

  useApprovalSync(
    useCallback(
      (evt: ApprovalDecidedEvent) => {
        setProposals((prev) => prev.filter((p) => p.id !== evt.proposalId));
        if (
          Array.isArray(evt.mutatedDomains) &&
          evt.mutatedDomains.length > 0
        ) {
          invalidateState(evt.mutatedDomains as MutatedDomain[]);
        }
      },
      [invalidateState],
    ),
  );

  const startDictation = useCallback(() => {
    const Ctor =
      (
        window as unknown as {
          SpeechRecognition?: new () => SpeechRecognitionLike;
          webkitSpeechRecognition?: new () => SpeechRecognitionLike;
        }
      ).SpeechRecognition ??
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => SpeechRecognitionLike;
        }
      ).webkitSpeechRecognition;
    if (!Ctor) {
      pushToast({
        title: "Dictation unavailable in this browser",
        tone: "bad",
      });
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-IN";
    rec.onresult = (ev) => {
      const text = ev.results?.[0]?.[0]?.transcript ?? "";
      if (text) setInputText((prev) => `${prev} ${text}`.trim());
    };
    rec.start();
  }, [pushToast]);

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
      setLiveTraceSteps([]);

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
      let localTraceSteps: ExecutionTraceStep[] = [];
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

          if (eventType === "step_start" && typeof data.stepId === "string") {
            const step: ExecutionTraceStep = {
              stepId: data.stepId,
              phase:
                typeof data.phase === "string"
                  ? (data.phase as ExecutionTraceStep["phase"])
                  : "thinking",
              title:
                typeof data.title === "string" ? data.title : "Processing...",
              ...(typeof data.detail === "string"
                ? { detail: data.detail }
                : {}),
              status: "running",
              thinkingChunks: [],
            };
            localTraceSteps = [...localTraceSteps, step];
            setLiveTraceSteps(localTraceSteps);
            setStreamingStatus(step.title);
            return;
          }

          if (
            eventType === "thinking_delta" &&
            typeof data.stepId === "string" &&
            typeof data.summaryChunk === "string"
          ) {
            localTraceSteps = localTraceSteps.map((s) =>
              s.stepId === data.stepId
                ? {
                    ...s,
                    thinkingChunks: [
                      ...(s.thinkingChunks ?? []),
                      data.summaryChunk as string,
                    ],
                  }
                : s,
            );
            setLiveTraceSteps(localTraceSteps);
            return;
          }

          if (
            eventType === "step_complete" &&
            typeof data.stepId === "string"
          ) {
            localTraceSteps = localTraceSteps.map((s) =>
              s.stepId === data.stepId
                ? {
                    ...s,
                    status:
                      data.status === "warning" || data.status === "error"
                        ? data.status
                        : "ok",
                    ...(typeof data.latencyMs === "number"
                      ? { latencyMs: data.latencyMs }
                      : {}),
                    ...(typeof data.summary === "string"
                      ? { summary: data.summary }
                      : {}),
                  }
                : s,
            );
            setLiveTraceSteps(localTraceSteps);
            return;
          }

          if (eventType === "ui_command") {
            if (
              data.action === "open_external_url" &&
              typeof data.url === "string" &&
              data.url.startsWith("https://")
            ) {
              window.open(data.url, "_blank", "noopener,noreferrer");
              pushToast({
                title: "Opened in your browser",
                description: String(data.label ?? data.url),
              });
            }
            return;
          }

          if (eventType === "browser_session_event") {
            const targetMode =
              typeof data.targetMode === "string" ? data.targetMode : "docker";
            if (targetMode !== "external") {
              if (data.session && typeof data.session === "object") {
                setActiveBrowserSession(data.session as LiveBrowserSessionView);
                setRightPaneMode("browser");
                setDockOpen(true);
                setActiveDockTab("browser");
              } else if (typeof data.sessionId === "string") {
                void fetch(`/api/jarvis/browser/sessions/${data.sessionId}`, {
                  credentials: "include",
                  cache: "no-store",
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((p: { session?: LiveBrowserSessionView } | null) => {
                    if (p?.session) {
                      setActiveBrowserSession(p.session);
                      setRightPaneMode("browser");
                      setDockOpen(true);
                      setActiveDockTab("browser");
                    }
                  })
                  .catch(() => {});
              }
            }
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

            const executionTrace: ExecutionTracePayload | undefined =
              data.executionTrace && typeof data.executionTrace === "object"
                ? (data.executionTrace as ExecutionTracePayload)
                : localTraceSteps.length > 0
                  ? {
                      steps: localTraceSteps.map((s) =>
                        s.status === "running" ? { ...s, status: "ok" } : s,
                      ),
                      totalLatencyMs:
                        typeof data.latencyMs === "number"
                          ? data.latencyMs
                          : Math.round(performance.now() - turnStart),
                      provider:
                        typeof data.provider === "string"
                          ? data.provider
                          : undefined,
                      model:
                        typeof data.model === "string" ? data.model : undefined,
                    }
                  : undefined;

            const finalized: ChatMessageRecord = {
              id: assistantId,
              role: "assistant",
              content: reply,
              metadata:
                hasQuestion ||
                routeTrace ||
                executionTrace ||
                actionChips.length > 0 ||
                places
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
                      ...(executionTrace ? { executionTrace } : {}),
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
            setLiveTraceSteps([]);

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

          if (eventType === "error_diagnostic") {
            errorReceived = true;
            const finalizedSteps = localTraceSteps.map((s) =>
              s.status === "running" ? { ...s, status: "error" as const } : s,
            );
            setLiveTraceSteps([]);
            setStreamingReply("");
            setErrorMessage(null);

            const diag: ErrorDiagnosticPayload = {
              code:
                typeof data.code === "string" ? data.code : "CHAT_TURN_FAILED",
              title:
                typeof data.title === "string"
                  ? data.title
                  : "Unable to Complete Request",
              explanation:
                typeof data.explanation === "string" && data.explanation.trim()
                  ? data.explanation.trim()
                  : `${activeAssistantName} encountered an issue completing this request.`,
              ...(data.remediationAction &&
              typeof data.remediationAction === "object"
                ? {
                    remediationAction:
                      data.remediationAction as ErrorDiagnosticPayload["remediationAction"],
                  }
                : {}),
            };

            const diagMsgId = `assistant_diag_${Date.now()}`;
            setDiagnosticByMsgId((prev) => ({ ...prev, [diagMsgId]: diag }));
            setMessages((prev) => [
              ...prev,
              {
                id: diagMsgId,
                role: "assistant",
                content: "",
                metadata:
                  finalizedSteps.length > 0
                    ? {
                        executionTrace: {
                          steps: finalizedSteps,
                          totalLatencyMs: Math.round(
                            performance.now() - turnStart,
                          ),
                        },
                      }
                    : null,
                createdAt: new Date(),
              },
            ]);
            return;
          }

          if (eventType === "error") {
            errorReceived = true;
            const errMsg =
              typeof data.message === "string" && data.message.trim()
                ? data.message.trim()
                : typeof data.error === "string" && data.error.trim()
                  ? data.error.trim()
                  : `${activeAssistantName} encountered an error.`;
            const combined = streamedText.trim()
              ? `${streamedText.trim()}\n\n---\n\n${errMsg}`
              : errMsg;
            setStreamingReply("");
            setLiveTraceSteps([]);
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
        setLiveTraceSteps([]);
      }
    },
    [activeAssistantName, invalidateState, isStreaming, pushToast],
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
    if (chip.kind === "open_route") {
      if (chip.route.startsWith("/admin")) {
        router.push(chip.route);
      }
      return;
    }
    const key = `${messageId}:${slotChipId}`;
    if (chip.kind === "browser_open_external") {
      if (/^https?:\/\//i.test(chip.url)) {
        window.open(chip.url, "_blank", "noopener,noreferrer");
        pushToast({
          title: "Opened in your browser",
          description: chip.siteLabel ?? chip.url,
        });
        setQuickChipState((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            settled: chip,
            statusLabel: `Opened ${chip.siteLabel ?? "in Browser"}`,
          },
        }));
      }
      return;
    }
    if (chip.kind === "browser_start_docker") {
      setQuickChipState((prev) => ({
        ...prev,
        [key]: { ...prev[key], loading: true, error: undefined },
      }));
      try {
        const res = await fetch("/api/jarvis/browser/sessions", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: chip.url,
            mode: chip.mode ?? "web_action",
            sessionKind: "general",
            goalPrompt: chip.objective ?? "",
          }),
        });
        const json = (await res.json().catch(() => null)) as {
          session?: LiveBrowserSessionView;
          error?: string;
          errorDiagnostic?: ErrorDiagnosticPayload;
        } | null;

        if (!res.ok || !json?.session) {
          const diag: ErrorDiagnosticPayload = json?.errorDiagnostic ?? {
            code: "BROWSER_START_FAILED",
            title: "Unable to Start Docker Browser",
            explanation:
              json?.error || "Docker browser session could not be started.",
            remediationAction: {
              label: "Open in My Browser",
              type: "open_external",
              url: chip.url,
            },
          };
          const diagMsgId = `assistant_diag_${Date.now()}`;
          setDiagnosticByMsgId((prev) => ({ ...prev, [diagMsgId]: diag }));
          setMessages((prev) => [
            ...prev,
            {
              id: diagMsgId,
              role: "assistant",
              content: "",
              metadata: null,
              createdAt: new Date(),
            },
          ]);
          setQuickChipState((prev) => ({
            ...prev,
            [key]: {
              ...prev[key],
              loading: false,
              error: diag.title,
            },
          }));
          return;
        }

        setActiveBrowserSession(json.session);
        setRightPaneMode("browser");
        setDockOpen(true);
        setActiveDockTab("browser");
        setQuickChipState((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            settled: chip,
            statusLabel: "Live Browser Opened",
          },
        }));
      } catch (err) {
        setQuickChipState((prev) => ({
          ...prev,
          [key]: {
            ...prev[key],
            loading: false,
            error: err instanceof Error ? err.message : "Failed",
          },
        }));
      }
      return;
    }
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
        metadata: { viaVoice: true } as ChatMessageRecord["metadata"],
        createdAt: new Date(),
      },
      {
        id: payload.assistantMessageId || `voice_a_${Date.now()}`,
        role: "assistant",
        content: payload.assistantReply,
        metadata: {
          viaVoice: true,
          ...(payload.executionSteps && payload.executionSteps.length > 0
            ? { executionTrace: { steps: payload.executionSteps } }
            : {}),
        } as ChatMessageRecord["metadata"],
        createdAt: new Date(),
      },
    ]);
    invalidateState(payload.mutatedDomains);
    if (payload.createdProposal) {
      const created = payload.createdProposal;
      setProposals((prev) =>
        prev.some((p) => p.id === created.id) ? prev : [created, ...prev],
      );
    } else if (payload.hasProposals || payload.proposalsChanged) {
      getPendingProposalsAction()
        .then((pRes) => {
          if (pRes.success && pRes.proposals) {
            setProposals(pRes.proposals);
          }
        })
        .catch(() => {});
    }
  }

  // Determine dock visibility
  const shouldShowDock =
    dockOpen && (activeBrowserSession || rightPaneMode !== "closed");

  return (
    <div
      className="flex size-full overflow-hidden"
      style={{ background: "var(--chat-bg)" }}
    >
      {/* Main Centered Thread + Composer Column */}
      <div className="flex min-w-0 flex-1 flex-col" style={{ minWidth: 0 }}>
        {/* Clean Single-Row Chat Header */}
        <header
          className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-6"
          style={{ borderColor: "var(--chat-line)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <h1
              className="text-sm font-semibold tracking-tight"
              style={{ color: "var(--chat-fg)" }}
            >
              {activeAssistantName} Chat
            </h1>
            {isStreaming && streamingStatus ? (
              <span
                className="inline-flex items-center gap-1.5 font-mono text-3xs"
                style={{ color: "var(--chat-fg)" }}
              >
                <Loader2 className="size-3 animate-spin" />
                {streamingStatus}
              </span>
            ) : proposals.length > 0 ? (
              <Badge
                tone="signal"
                dot
                className="font-mono text-[10.5px] tabular-nums"
              >
                {proposals.length} pending
              </Badge>
            ) : (
              <span
                className="font-mono text-3xs"
                style={{ color: "var(--chat-mut)" }}
              >
                Idle · ready
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={isLiveCallOpen ? "default" : "outline"}
              data-testid="live-call-trigger"
              onClick={() => setIsLiveCallOpen((v) => !v)}
              style={{
                borderColor: "var(--chat-line)",
                background: isLiveCallOpen ? "var(--chat-fg)" : "transparent",
                color: isLiveCallOpen ? "var(--chat-bg)" : "inherit",
              }}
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
                    style={{ borderColor: "var(--chat-line)" }}
                  >
                    <Trash2 className="size-3.5" />
                    <span className="hidden sm:inline">Clear</span>
                  </Button>
                }
              />
            ) : null}

            {activeBrowserSession ? (
              <Button
                type="button"
                size="sm"
                variant={rightPaneMode === "browser" ? "default" : "outline"}
                onClick={() =>
                  setRightPaneMode((v) =>
                    v === "browser" ? "closed" : "browser",
                  )
                }
                aria-expanded={rightPaneMode === "browser"}
                aria-label="Toggle live browser dock"
                style={{ borderColor: "var(--chat-line)" }}
              >
                <Monitor className="size-3.5" />
                <span className="hidden sm:inline">Browser</span>
              </Button>
            ) : null}

            <Button
              type="button"
              size="sm"
              variant={rightPaneMode === "context" ? "default" : "outline"}
              onClick={() =>
                setRightPaneMode((v) =>
                  v === "context" ? "closed" : "context",
                )
              }
              aria-expanded={rightPaneMode === "context"}
              aria-label="Toggle workspace context drawer"
              style={{ borderColor: "var(--chat-line)" }}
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
                {showWelcomeBanner && messages.length > 0 ? (
                  <div
                    className="space-y-3 rounded-xl border p-4"
                    style={{
                      borderColor: "var(--chat-line)",
                      background: "var(--chat-pan)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p
                          className="font-mono text-3xs tracking-widest uppercase"
                          style={{ color: "var(--chat-mut)" }}
                        >
                          Brain Compiled · Command Deck Ready
                        </p>
                        <h2
                          className="mt-1 text-base font-semibold"
                          style={{ color: "var(--chat-fg)" }}
                        >
                          Welcome, {preferredAddress}. {activeAssistantName} is
                          calibrated to your operating rules.
                        </h2>
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss welcome banner"
                        onClick={() => setShowWelcomeBanner(false)}
                        className="cursor-pointer rounded-sm p-1 transition-colors"
                        style={{ color: "var(--chat-mut)" }}
                        onMouseEnter={(e) =>
                          (e.currentTarget.style.color = "var(--chat-fg)")
                        }
                        onMouseLeave={(e) =>
                          (e.currentTarget.style.color = "var(--chat-mut)")
                        }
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
                          className="cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors"
                          style={{
                            borderColor: "var(--chat-line)",
                            background: "var(--chat-bg)",
                            color: "var(--chat-fg)",
                          }}
                          onMouseEnter={(e) =>
                            (e.currentTarget.style.borderColor =
                              "var(--chat-fg)")
                          }
                          onMouseLeave={(e) =>
                            (e.currentTarget.style.borderColor =
                              "var(--chat-line)")
                          }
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
                      <p
                        className="font-mono text-3xs tracking-widest uppercase"
                        style={{ color: "var(--chat-faint)" }}
                      >
                        {showWelcomeBanner
                          ? "Brain Compiled · Command Deck Ready"
                          : `${activeAssistantName} Command Chat`}
                      </p>
                      <h2
                        className="font-serif text-3xl sm:text-4xl"
                        style={{ color: "var(--chat-fg)" }}
                      >
                        {showWelcomeBanner
                          ? `Ready when you are, ${preferredAddress}.`
                          : "How can I help right now?"}
                      </h2>
                      <p
                        className="mx-auto max-w-md text-xs"
                        style={{ color: "var(--chat-mut)" }}
                      >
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
                          className="cursor-pointer rounded-full border px-3.5 py-1.5 text-xs transition-colors"
                          style={{
                            borderColor: "var(--chat-line)",
                            background: "var(--chat-pan)",
                            color: "var(--chat-mut)",
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.borderColor =
                              "var(--chat-fg)";
                            e.currentTarget.style.color = "var(--chat-fg)";
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.borderColor =
                              "var(--chat-line)";
                            e.currentTarget.style.color = "var(--chat-mut)";
                          }}
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {messages.map((msg) => {
                  const isUser = msg.role === "user";
                  const diagnostic = diagnosticByMsgId[msg.id];
                  const telemetry = telemetryByMsgId[msg.id];

                  return (
                    <ChatMessageV10
                      key={msg.id}
                      message={msg}
                      isUser={isUser}
                      diagnostic={diagnostic}
                      telemetry={telemetry}
                      onQuickChip={(chip) =>
                        handleQuickChip(msg.id, `${msg.id}:${chip.id}`, chip)
                      }
                      onRetry={sendMessage}
                    />
                  );
                })}

                {/* Streaming Assistant Message */}
                {isStreaming && (
                  <div
                    className="a"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    {liveTraceSteps.length > 0 ? (
                      <details
                        className="tr"
                        style={{
                          border: "1px solid var(--chat-line)",
                          borderRadius: "10px",
                          background: "var(--chat-pan)",
                        }}
                      >
                        <summary
                          style={{
                            padding: "8px 12px",
                            cursor: "default",
                            listStyle: "none",
                            display: "flex",
                            gap: "8px",
                            alignItems: "center",
                          }}
                        >
                          <span
                            style={{
                              transition: ".2s",
                              transform: "rotate(90deg)",
                            }}
                          >
                            ›
                          </span>
                          <span
                            style={{
                              font: "600 10.5px ui-monospace, Menlo, monospace",
                              letterSpacing: "0.06em",
                              textTransform: "uppercase",
                              color: "var(--chat-mut)",
                            }}
                          >
                            Working on your request
                          </span>
                        </summary>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "62px 1fr auto",
                            gap: "8px",
                            padding: "6px 12px",
                            borderTop: "1px solid var(--chat-line)",
                            fontSize: "12.5px",
                          }}
                        >
                          {liveTraceSteps.map((step) => (
                            <div
                              key={step.stepId}
                              style={{ display: "contents" }}
                            >
                              <b
                                style={{
                                  font: "600 10.5px ui-monospace, Menlo, monospace",
                                  letterSpacing: "0.06em",
                                }}
                              >
                                {step.phase?.toUpperCase() || "STEP"}
                              </b>
                              <span style={{ color: "var(--chat-fg)" }}>
                                {step.title}
                              </span>
                              {step.status === "running" ? (
                                <span style={{ color: "var(--chat-mut)" }}>
                                  live
                                </span>
                              ) : (
                                <span
                                  style={{
                                    color: "var(--chat-mut)",
                                    fontVariantNumeric: "tabular-nums",
                                  }}
                                >
                                  {step.latencyMs ? `${step.latencyMs}ms` : ""}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : (
                      <div
                        style={{
                          color: "var(--chat-mut)",
                          fontSize: "12px",
                          padding: "8px 0",
                        }}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            style={{
                              width: "7px",
                              height: "7px",
                              borderRadius: "50%",
                              background: "var(--chat-fg)",
                              animation: "pl 1s infinite",
                            }}
                          />
                          {streamingStatus || "Thinking..."}
                        </span>
                      </div>
                    )}
                    <div
                      style={{
                        color: "var(--chat-fg)",
                        minHeight: "20px",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {streamingReply}
                    </div>
                  </div>
                )}

                <div ref={threadEndRef} />
              </div>
            </div>

            {/* Composer */}
            <ComposerV10
              inputText={inputText}
              onInputChange={setInputText}
              onSubmit={sendMessage}
              onVoiceClick={startDictation}
              isStreaming={isStreaming}
            />
          </>
        )}

        {/* Right Dock (Browser / Context) */}
        {shouldShowDock && (
          <ChatDockV10
            open={dockOpen}
            onClose={() => setDockOpen(false)}
            activeTab={activeDockTab}
            onTabChange={setActiveDockTab}
            pendingProposals={proposals}
            browserSession={activeBrowserSession}
            onBrowserSessionUpdate={setActiveBrowserSession}
            isMobile={window.innerWidth < 1024}
          />
        )}
      </div>
    </div>
  );
}
