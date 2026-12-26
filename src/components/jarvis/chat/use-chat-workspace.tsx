import { splitModelSelection } from "@/components/jarvis/agent-model-bar";
import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  JobApplicationDto,
  MediaActionDto,
  MediaStateDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { useTaskPresence } from "@/hooks/use-task-presence";
import type { FallbackConfig } from "@/lib/voice-provider";
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_TURN_CHARS,
  MAX_TURN_UTF8_BYTES,
  countCodePoints,
  createTurnId,
  mergeDraftOnFailure,
  sanitizeErrorMessage,
  utf8ByteLength,
} from "./chat-limits";
import type { MemoryReceiptDto, Message } from "./chat-model";
import { useChatUiStore } from "./chat-ui-store";
import {
  hasListeningField,
  normalizeListeningState,
  type ListeningStateDto,
} from "./chat-listening";
import { useChatBackground } from "./use-chat-background";
import { useChatFacts } from "./use-chat-facts";
import { useChatSessions } from "./use-chat-sessions";

export type {
  ListeningPendingQuestionDto,
  ListeningStateDto,
} from "./chat-listening";

export function useChatWorkspace() {
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [turnEventOffset, setTurnEventOffset] = useState(0);
  const [assistantName, setAssistantName] = useState("JARVIS");
  const [agentId, setAgentId] = useState("auto");
  const [modelValue, setModelValue] = useState("");
  const [voiceDrawerOpen, setVoiceDrawerOpen] = useState(false);
  const [voicePrefs, setVoicePrefs] = useState({
    profile: {} as Partial<FallbackConfig>,
    speechLocale: "en-IN",
    silenceDurationMs: 700,
    voiceCallAutoSend: true,
    liveCall: { ...DEFAULT_LIVE_CALL_CONFIG },
  });
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [saveDialogTarget, setSaveDialogTarget] = useState<{
    messageId: string;
    content: string;
    promptHint?: string;
  } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tempSeqRef = useRef(0);
  const turnAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const failedDraftsRef = useRef<Map<string, Message>>(new Map());
  const draftTurnIdRef = useRef<string | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const sendPromptRef = useRef<
    (
      rawPrompt: string,
      opts?: {
        retryMessageId?: string;
        turnId?: string;
        fromComposer?: boolean;
      },
    ) => Promise<void>
  >(async () => {});

  const pinnedToBottom = useChatUiStore((s) => s.pinnedToBottom);
  const setPinnedToBottom = useChatUiStore((s) => s.setPinnedToBottom);
  const resetVisibleCount = useChatUiStore((s) => s.resetVisibleCount);
  const openImportDialog = useChatUiStore((s) => s.openImportDialog);

  const {
    activeRuns,
    events: liveEvents,
    streamingReplies,
    skillSuggestions,
    backgroundVersion,
    swarmVersion,
    clearStreamingReply,
    connected: sseConnected,
    subscribeBackground,
  } = useJarvisLiveStream();

  const factsApi = useChatFacts(setNotice);
  const backgroundApi = useChatBackground(activeSessionRef);
  const refreshBackgroundTasks = backgroundApi.refreshBackgroundTasks;
  const sessionsApi = useChatSessions({
    agentId,
    setAgentId,
    setNotice,
    setAssistantName,
    setVoicePrefs,
    refreshFacts: factsApi.refreshFacts,
    refreshBackgroundTasks,
    setBackgroundTasks: backgroundApi.setBackgroundTasks,
    resetVisibleCount,
    setPinnedToBottom,
    failedDraftsRef,
    draftTurnIdRef,
    activeSessionRef,
  });

  const {
    activeSessionId,
    messages,
    setMessages,
    listeningState,
    setListeningState,
    loadSessions,
    loadMessages,
    historyRequest,
    selectSession: selectSessionBase,
  } = sessionsApi;

  useEffect(() => {
    if (backgroundVersion > 0) {
      void refreshBackgroundTasks(activeSessionId);
      if (activeSessionId) void loadMessages(activeSessionId);
    }
  }, [
    activeSessionId,
    backgroundVersion,
    loadMessages,
    refreshBackgroundTasks,
  ]);

  useEffect(() => {
    if (swarmVersion > 0 && activeSessionId) void loadMessages(activeSessionId);
  }, [activeSessionId, loadMessages, swarmVersion]);

  useEffect(() => {
    if (pinnedToBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [messages.length, pinnedToBottom]);

  const jumpToLatest = useCallback(() => {
    setPinnedToBottom(true);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [setPinnedToBottom]);

  const selectSession = async (
    session: Parameters<typeof selectSessionBase>[0],
  ) => {
    setMobileDrawerOpen(false);
    await selectSessionBase(session);
  };

  const { providerOverride, modelOverride } = splitModelSelection(modelValue);

  const voice = useJarvisVoice({
    agentId,
    sessionId: activeSessionId,
    providerOverride,
    modelOverride,
    autoSpeak: true,
    defaultLiveMode: voicePrefs.voiceCallAutoSend,
    silenceDurationMs: voicePrefs.silenceDurationMs,
    speechLocale: voicePrefs.speechLocale,
    liveCall: voicePrefs.liveCall,
    onTurnResult: (res) => {
      if (
        typeof window !== "undefined" &&
        (res.mediaAction || (res as { mediaState?: MediaStateDto }).mediaState)
      ) {
        window.dispatchEvent(
          new CustomEvent("jarvis:media-action", {
            detail: {
              mediaAction: res.mediaAction,
              mediaState: (res as { mediaState?: MediaStateDto }).mediaState,
            },
          }),
        );
      }
      if (hasListeningField(res)) {
        setListeningState(normalizeListeningState(res.listeningState));
      }
      if (
        (res as { focusApprove?: boolean }).focusApprove &&
        typeof window !== "undefined"
      ) {
        const focusProposalId = (res as { focusProposalId?: string })
          .focusProposalId;
        window.dispatchEvent(
          new CustomEvent("jarvis:focus-approve", {
            detail: focusProposalId
              ? { proposalId: focusProposalId }
              : undefined,
          }),
        );
      }
      void loadMessages(activeSessionId);
      void loadSessions(activeSessionId);
      void factsApi.refreshFacts();
    },
  });
  useTaskPresence(voice, voicePrefs.profile, subscribeBackground);

  const stopExecution = useCallback(() => {
    const hadTurn = Boolean(turnAbortRef.current);
    const runId = activeRunIdRef.current;
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    activeRunIdRef.current = null;
    voice.stopAll();
    if (hadTurn) {
      setIsLoading(false);
      setNotice({ tone: "ok", text: "Execution stopped." });
      const endpoint = runId
        ? `/api/jarvis/runs/${encodeURIComponent(runId)}/cancel`
        : "/api/jarvis/runs/cancel-active";
      void fetch(endpoint, { method: "POST" }).catch(() => {});
    }
  }, [voice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (isLoading || voice.voiceState !== "idle")) {
        e.preventDefault();
        stopExecution();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isLoading, stopExecution, voice.voiceState]);

  const sendPrompt = async (
    rawPrompt: string,
    opts?: { retryMessageId?: string; turnId?: string; fromComposer?: boolean },
  ) => {
    const userMessage = rawPrompt.trim();
    if (!userMessage || isLoading) return;

    const cpLen = countCodePoints(userMessage);
    const byteLen = utf8ByteLength(userMessage);
    if (cpLen > MAX_TURN_CHARS || byteLen > MAX_TURN_UTF8_BYTES) {
      setNotice({
        tone: "bad",
        text: `Message is ${cpLen.toLocaleString()} characters (limit ${MAX_TURN_CHARS.toLocaleString()}). Opened Private Import so nothing is truncated.`,
      });
      openImportDialog(userMessage);
      return;
    }

    const clientTurnId =
      opts?.turnId ?? draftTurnIdRef.current ?? createTurnId();
    draftTurnIdRef.current = clientTurnId;

    if (opts?.fromComposer !== false && !opts?.retryMessageId) {
      setInput("");
    }
    setIsLoading(true);
    setTurnEventOffset(liveEvents.length);
    setNotice(null);
    setPinnedToBottom(true);

    historyRequest.current?.abort();
    let sid = activeSessionId;
    if (!sid) {
      sid = await sessionsApi.handleCreateSession();
      if (!sid) {
        setIsLoading(false);
        setInput((cur) => mergeDraftOnFailure(cur, userMessage));
        setNotice({
          tone: "bad",
          text: "Could not start a chat session. Your draft is preserved — retry.",
        });
        return;
      }
    }
    clearStreamingReply(sid);

    let tempId = opts?.retryMessageId;
    if (tempId) {
      failedDraftsRef.current.delete(tempId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, deliveryState: "sending", errorMessage: null }
            : m,
        ),
      );
    } else {
      tempSeqRef.current += 1;
      tempId = `temp-${tempSeqRef.current}`;
      const optimistic: Message = {
        id: tempId,
        role: "user",
        content: userMessage,
        clientTurnId,
        deliveryState: "sending",
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimistic]);
    }

    turnAbortRef.current?.abort();
    const ctrl = new AbortController();
    turnAbortRef.current = ctrl;

    const markFailed = (cause: string) => {
      const failedMsg: Message = {
        id: tempId!,
        role: "user",
        content: userMessage,
        clientTurnId,
        deliveryState: "failed",
        errorMessage: cause,
        createdAt: new Date().toISOString(),
      };
      failedDraftsRef.current.set(tempId!, failedMsg);
      setMessages((prev) => prev.map((m) => (m.id === tempId ? failedMsg : m)));
      setInput((cur) => mergeDraftOnFailure(cur, userMessage));
      setNotice({ tone: "bad", text: cause });
    };

    try {
      const res = await fetch("/api/jarvis/turn", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Client-Turn-Id": clientTurnId,
        },
        body: JSON.stringify({
          prompt: userMessage,
          saveMessages: true,
          agentId,
          sessionId: sid,
          turnId: clientTurnId,
          providerOverride,
          modelOverride,
        }),
        signal: ctrl.signal,
      });

      if (res.ok) {
        const data = (await res.json()) as {
          messageId?: string;
          userMessageId?: string;
          createdAt?: string;
          userCreatedAt?: string;
          runId?: string;
          reply: string;
          cancelled?: boolean;
          agents?: string[];
          regions?: string[];
          model?: string;
          streamed?: boolean;
          providerUnavailable?: boolean;
          contextBudget?: Record<string, unknown> | null;
          memoryReceipt?: MemoryReceiptDto | null;
          backgroundQueued?: number;
          swarmRunId?: string;
          swarmPending?: boolean;
          needsClarification?: boolean;
          clarificationOptions?: string[];
          proposals?: TurnProposalDto[];
          browserChoice?: BrowserChoiceDto | null;
          browserLaunched?: BrowserLaunchedDto | null;
          notesSaved?: SavedNoteDto[];
          researchArtifactId?: string | null;
          skillSuggestion?: SkillSuggestionDto | null;
          jobListings?: JobApplicationDto[];
          mediaAction?: MediaActionDto | null;
          mediaState?: MediaStateDto | null;
          listeningState?: ListeningStateDto | null;
        };
        if (data.runId) activeRunIdRef.current = data.runId;
        if (data.cancelled || ctrl.signal.aborted) {
          return;
        }
        if (hasListeningField(data)) {
          setListeningState(normalizeListeningState(data.listeningState));
        }
        draftTurnIdRef.current = null;
        failedDraftsRef.current.delete(tempId);
        if (
          typeof window !== "undefined" &&
          (data.mediaAction || data.mediaState)
        ) {
          window.dispatchEvent(
            new CustomEvent("jarvis:media-action", {
              detail: {
                mediaAction: data.mediaAction,
                mediaState: data.mediaState,
              },
            }),
          );
        }
        if (sid) clearStreamingReply(sid);
        if (data.runId) clearStreamingReply(data.runId);
        setMessages((prev) => {
          const updated = prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  id: data.userMessageId ?? m.id,
                  deliveryState: "sent" as const,
                  errorMessage: null,
                  createdAt: data.userCreatedAt || m.createdAt,
                }
              : m,
          );
          const assistantId =
            data.messageId ?? `assistant-${tempSeqRef.current}`;
          if (updated.some((m) => m.id === assistantId)) return updated;
          return [
            ...updated,
            {
              id: assistantId,
              role: "assistant",
              content: data.reply,
              memoryStatus: data.memoryReceipt?.status ?? null,
              memoryReceipt: data.memoryReceipt ?? null,
              metadata: {
                runId: data.runId,
                agents: data.agents,
                regions: data.regions,
                model: data.model,
                streamed: data.streamed,
                providerUnavailable: data.providerUnavailable,
                contextBudget: data.contextBudget,
                memoryReceipt: data.memoryReceipt,
                backgroundQueued: data.backgroundQueued,
                swarmRunId: data.swarmRunId,
                swarmPending: data.swarmPending,
                needsClarification: data.needsClarification,
                clarificationOptions: data.clarificationOptions,
                proposals: data.proposals,
                browserChoice: data.browserChoice,
                browserLaunched: data.browserLaunched,
                notesSaved: data.notesSaved,
                researchArtifactId: data.researchArtifactId,
                skillSuggestion: data.skillSuggestion,
                jobListings: data.jobListings,
                mediaAction: data.mediaAction,
              },
              createdAt: data.createdAt || new Date().toISOString(),
            },
          ];
        });
        void loadSessions(sid);
        void factsApi.refreshFacts();
        if (data.backgroundQueued) {
          void refreshBackgroundTasks(sid);
        }
      } else {
        const errPayload = await res.json().catch(() => null);
        markFailed(sanitizeErrorMessage(res.status, errPayload));
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      markFailed(
        "Network interrupted while sending. Your message is preserved — Retry to send safely without duplicates.",
      );
    } finally {
      if (turnAbortRef.current === ctrl) {
        turnAbortRef.current = null;
        activeRunIdRef.current = null;
      }
      setIsLoading(false);
    }
  };

  const retryFailedMessage = (msg: Message) => {
    void sendPrompt(msg.content, {
      retryMessageId: msg.id,
      turnId: msg.clientTurnId ?? createTurnId(),
      fromComposer: false,
    });
  };

  const editFailedMessage = (msg: Message) => {
    draftTurnIdRef.current = msg.clientTurnId ?? createTurnId();
    failedDraftsRef.current.delete(msg.id);
    setMessages((prev) => prev.filter((m) => m.id !== msg.id));
    setInput(msg.content);
  };

  useEffect(() => {
    sendPromptRef.current = sendPrompt;
  });

  const finishListening = useCallback(() => {
    if (isLoading) return;
    void sendPromptRef.current("done", { fromComposer: false });
  }, [isLoading]);

  const cancelListening = useCallback(async () => {
    if (isLoading) return;
    const sid = activeSessionRef.current;
    if (sid) {
      try {
        const res = await fetch(
          `/api/jarvis/chat/sessions/${encodeURIComponent(sid)}/listening/cancel`,
          { method: "POST" },
        );
        if (res.ok) {
          const payload = (await res.json().catch(() => null)) as unknown;
          setListeningState(
            hasListeningField(payload)
              ? normalizeListeningState(payload.listeningState)
              : null,
          );
          setNotice({ tone: "ok", text: "Listening cancelled." });
          void loadSessions(sid);
          return;
        }
        if (res.status !== 404 && res.status !== 405) {
          const errPayload = await res.json().catch(() => null);
          setNotice({
            tone: "bad",
            text: sanitizeErrorMessage(
              res.status,
              errPayload,
              "Could not cancel listening mode.",
            ),
          });
          return;
        }
      } catch {
        // Fall through to turn-based cancel if the endpoint is unreachable.
      }
    }
    await sendPromptRef.current("cancel", { fromComposer: false });
  }, [isLoading, loadSessions, setListeningState]);

  const answerPendingNow = useCallback(
    (questionText?: string) => {
      if (isLoading) return;
      const clean = questionText?.trim();
      void sendPromptRef.current(
        clean ? `Answer that now: ${clean}` : "Answer that now",
        { fromComposer: false },
      );
    },
    [isLoading],
  );

  const pendingSkill = activeSessionId
    ? skillSuggestions[activeSessionId]
    : undefined;
  let visibleMessages = messages;
  if (pendingSkill) {
    let lastAssistant = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant") {
        lastAssistant = i;
        break;
      }
    }
    const target = lastAssistant >= 0 ? messages[lastAssistant] : undefined;
    if (
      target &&
      target.metadata?.skillSuggestion?.proposalId !== pendingSkill.proposalId
    ) {
      visibleMessages = messages.map((item, i) =>
        i === lastAssistant
          ? {
              ...item,
              metadata: { ...item.metadata, skillSuggestion: pendingSkill },
            }
          : item,
      );
    }
  }

  return {
    assistantName,
    desktopSidebarOpen,
    mobileDrawerOpen,
    handleCreateSession: sessionsApi.handleCreateSession,
    patchActiveSession: sessionsApi.patchActiveSession,
    setDesktopSidebarOpen,
    setMobileDrawerOpen,
    sessionSearch: sessionsApi.sessionSearch,
    setSessionSearch: sessionsApi.setSessionSearch,
    filteredSessions: sessionsApi.filteredSessions,
    activeSessionId,
    editingSessionId: sessionsApi.editingSessionId,
    handleRenameSession: sessionsApi.handleRenameSession,
    editingTitle: sessionsApi.editingTitle,
    setEditingTitle: sessionsApi.setEditingTitle,
    setEditingSessionId: sessionsApi.setEditingSessionId,
    selectSession,
    handleTogglePin: sessionsApi.handleTogglePin,
    handleDeleteSession: sessionsApi.handleDeleteSession,
    activeSession: sessionsApi.activeSession,
    agentId,
    setAgentId,
    modelValue,
    setModelValue,
    setVoiceDrawerOpen,
    voiceDrawerOpen,
    voice,
    isLoading,
    notice,
    setNotice,
    activeRuns,
    liveEvents,
    messages,
    sendPrompt,
    retryFailedMessage,
    editFailedMessage,
    visibleMessages,
    loadMessages,
    setSaveDialogTarget,
    streamingReplies,
    sseConnected,
    swarmVersion,
    turnEventOffset,
    messagesEndRef,
    scrollContainerRef,
    jumpToLatest,
    input,
    setInput,
    stopExecution,
    saveDialogTarget,
    setMessages,
    facts: factsApi.facts,
    factsLoading: factsApi.factsLoading,
    refreshFacts: factsApi.refreshFacts,
    approveFact: factsApi.approveFact,
    updateFactContent: factsApi.updateFactContent,
    forgetFact: factsApi.forgetFact,
    retryFactEmbedding: factsApi.retryFactEmbedding,
    backgroundTasks: backgroundApi.backgroundTasks,
    refreshBackgroundTasks,
    cancelBackgroundTask: (taskId: string) =>
      backgroundApi.cancelBackgroundTask(taskId, activeSessionId),
    listeningState,
    finishListening,
    cancelListening,
    answerPendingNow,
  };
}
export type ChatWorkspace = ReturnType<typeof useChatWorkspace>;
