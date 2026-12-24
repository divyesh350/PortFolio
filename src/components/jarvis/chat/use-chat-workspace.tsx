import { splitModelSelection } from "@/components/jarvis/agent-model-bar";
import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type { AgentTaskItem } from "@/components/jarvis/shared/agent-activity-card";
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
  reconcilePersistedMessages,
  sanitizeErrorMessage,
  utf8ByteLength,
} from "./chat-limits";
import type {
  ChatSessionDto,
  MemoryFactDto,
  MemoryReceiptDto,
  Message,
} from "./chat-model";
import { useChatUiStore } from "./chat-ui-store";

export interface ListeningPendingQuestionDto {
  id: string;
  text: string;
  createdAt: string;
}

export interface ListeningStateDto {
  active: boolean;
  pendingCount: number;
  pendingQuestions: ListeningPendingQuestionDto[];
  constraints: string[];
}

type SessionWithListeningDto = ChatSessionDto & {
  listeningState?: ListeningStateDto | null;
};

/**
 * Validates and normalizes a `listeningState` payload returned from session or
 * turn responses, returning null when inactive or malformed.
 */
function normalizeListeningState(raw: unknown): ListeningStateDto | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.active !== true) return null;
  const rawQuestions = Array.isArray(candidate.pendingQuestions)
    ? candidate.pendingQuestions
    : [];
  const pendingQuestions: ListeningPendingQuestionDto[] = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== "object") continue;
    const q = item as Record<string, unknown>;
    const text = typeof q.text === "string" ? q.text.trim() : "";
    if (!text) continue;
    pendingQuestions.push({
      id:
        typeof q.id === "string" && q.id.trim()
          ? q.id
          : `q-${pendingQuestions.length + 1}`,
      text,
      createdAt: typeof q.createdAt === "string" ? q.createdAt : "",
    });
  }
  const constraints = Array.isArray(candidate.constraints)
    ? candidate.constraints.filter(
        (c): c is string => typeof c === "string" && c.trim().length > 0,
      )
    : [];
  const pendingCount =
    typeof candidate.pendingCount === "number" &&
    Number.isFinite(candidate.pendingCount) &&
    candidate.pendingCount >= 0
      ? Math.max(Math.floor(candidate.pendingCount), pendingQuestions.length)
      : pendingQuestions.length;
  return {
    active: true,
    pendingCount,
    pendingQuestions,
    constraints,
  };
}

function hasListeningField(obj: unknown): obj is { listeningState?: unknown } {
  return Boolean(obj && typeof obj === "object" && "listeningState" in obj);
}

export function useChatWorkspace() {
  const [sessions, setSessions] = useState<ChatSessionDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const [messages, setMessages] = useState<Message[]>([]);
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
  const [facts, setFacts] = useState<MemoryFactDto[]>([]);
  const [factsLoading, setFactsLoading] = useState(false);
  const [backgroundTasks, setBackgroundTasks] = useState<AgentTaskItem[]>([]);
  const [listeningState, setListeningState] =
    useState<ListeningStateDto | null>(null);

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

  useEffect(() => {
    activeSessionRef.current = activeSessionId;
  }, [activeSessionId]);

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

  const refreshFacts = useCallback(async () => {
    setFactsLoading(true);
    try {
      const res = await fetch("/api/brain/facts?limit=50", {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { facts?: MemoryFactDto[] };
        if (Array.isArray(data.facts)) setFacts(data.facts);
      }
    } catch {
      // Keep existing facts on transient error.
    } finally {
      setFactsLoading(false);
    }
  }, []);

  const refreshBackgroundTasks = useCallback(async (sid?: string | null) => {
    const target = sid ?? activeSessionRef.current;
    try {
      const qs = target ? `?sessionId=${encodeURIComponent(target)}` : "";
      const res = await fetch(`/api/jarvis/background${qs}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const rows = (await res.json()) as AgentTaskItem[];
        if (Array.isArray(rows)) setBackgroundTasks(rows);
      }
    } catch {
      // Keep last state on transient error.
    }
  }, []);

  const loadSessions = useCallback(async (preferredId?: string | null) => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        cache: "no-store",
      });
      if (!res.ok) return null;
      const list = (await res.json()) as SessionWithListeningDto[];
      setSessions(list);
      const targetId =
        preferredId && list.some((s) => s.id === preferredId)
          ? preferredId
          : (list[0]?.id ?? null);
      const resolvedId = activeSessionRef.current;
      const effectiveId =
        resolvedId && list.some((s) => s.id === resolvedId)
          ? resolvedId
          : targetId;
      const effectiveSession = list.find((s) => s.id === effectiveId);
      if (effectiveSession && hasListeningField(effectiveSession)) {
        setListeningState(
          normalizeListeningState(effectiveSession.listeningState),
        );
      }
      setActiveSessionId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : targetId,
      );
      return targetId;
    } catch {
      return null;
    }
  }, []);

  const historyRequest = useRef<AbortController | null>(null);
  const loadMessages = useCallback(async (sessionIdParam?: string | null) => {
    const sid = sessionIdParam ?? activeSessionRef.current;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    try {
      const qs = new URLSearchParams({ limit: "500" });
      if (sid) qs.set("sessionId", sid);
      const msgRes = await fetch(`/api/jarvis/messages?${qs.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!msgRes.ok) throw new Error(String(msgRes.status));
      const persisted: Message[] = await msgRes.json();
      if (!Array.isArray(persisted)) throw new Error("Invalid history");
      if (controller.signal.aborted) return;
      const localFailed = Array.from(failedDraftsRef.current.values());
      setMessages(reconcilePersistedMessages(persisted, localFailed));
    } catch {
      if (controller.signal.aborted) return;
      setNotice({
        tone: "bad",
        text: "Failed to load conversation history.",
      });
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/jarvis/chat/sessions", { cache: "no-store" }),
      fetch("/api/jarvis/settings", { cache: "no-store" }),
    ])
      .then(async ([sessRes, setRes]) => {
        if (!active) return;
        if (setRes.ok) {
          const s = (await setRes.json()) as {
            assistantName?: string;
            voiceCallAutoSend?: boolean;
            voiceFallbackConfig?: Partial<FallbackConfig> & {
              speechLocale?: string;
              turnDetection?: { silenceDurationMs?: number };
              liveCall?: typeof DEFAULT_LIVE_CALL_CONFIG;
            };
          };
          if (s.assistantName) setAssistantName(s.assistantName);
          const vc = s.voiceFallbackConfig ?? {};
          setVoicePrefs({
            profile: vc,
            speechLocale: vc.speechLocale ?? "en-IN",
            silenceDurationMs: vc.turnDetection?.silenceDurationMs ?? 700,
            voiceCallAutoSend: s.voiceCallAutoSend ?? true,
            liveCall: {
              ...DEFAULT_LIVE_CALL_CONFIG,
              ...vc.liveCall,
            },
          });
        }
        if (!active || activeSessionRef.current) return;
        if (!sessRes.ok) throw new Error(String(sessRes.status));
        {
          const list = (await sessRes.json()) as SessionWithListeningDto[];
          if (!active || activeSessionRef.current) return;
          setSessions(list);
          const first = list[0];
          if (first) {
            setActiveSessionId(first.id);
            if (hasListeningField(first)) {
              setListeningState(normalizeListeningState(first.listeningState));
            }
            void refreshBackgroundTasks(first.id);
          }
          await loadMessages(first?.id);
        }
        if (active) void refreshFacts();
      })
      .catch(() => {
        if (active) {
          setNotice({
            tone: "bad",
            text: "Failed to load conversation history.",
          });
        }
      });
    return () => {
      active = false;
      historyRequest.current?.abort();
    };
  }, [loadMessages, refreshBackgroundTasks, refreshFacts]);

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

  // Smart scroll: never yank the user down while reviewing earlier messages.
  useEffect(() => {
    if (pinnedToBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [messages.length, pinnedToBottom]);

  const jumpToLatest = useCallback(() => {
    setPinnedToBottom(true);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [setPinnedToBottom]);

  const selectSession = async (session: SessionWithListeningDto) => {
    failedDraftsRef.current.clear();
    draftTurnIdRef.current = null;
    resetVisibleCount();
    setPinnedToBottom(true);
    setMessages([]);
    setActiveSessionId(session.id);
    setAgentId(session.agentId || "auto");
    setMobileDrawerOpen(false);
    setListeningState(
      hasListeningField(session)
        ? normalizeListeningState(session.listeningState)
        : null,
    );
    await loadMessages(session.id);
    void refreshBackgroundTasks(session.id);
  };

  const handleCreateSession = async (opts?: {
    isTemporary?: boolean;
  }): Promise<string | null> => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: opts?.isTemporary ? "Temporary Chat" : "New Chat",
          agentId,
          isTemporary: Boolean(opts?.isTemporary),
          memoryEnabled: !opts?.isTemporary,
        }),
      });
      if (!res.ok) {
        setNotice({
          tone: "bad",
          text: sanitizeErrorMessage(
            res.status,
            await res.json().catch(() => null),
            "Failed to create chat session.",
          ),
        });
        return null;
      }
      const created = (await res.json()) as SessionWithListeningDto;
      setSessions((prev) => [created, ...prev]);
      historyRequest.current?.abort();
      failedDraftsRef.current.clear();
      setActiveSessionId(created.id);
      setMessages([]);
      setBackgroundTasks([]);
      setListeningState(null);
      resetVisibleCount();
      return created.id;
    } catch {
      setNotice({ tone: "bad", text: "Failed to create chat session." });
      return null;
    }
  };

  const patchActiveSession = async (
    patch: Partial<
      Pick<
        ChatSessionDto,
        | "title"
        | "pinned"
        | "archived"
        | "agentId"
        | "isTemporary"
        | "memoryEnabled"
      >
    >,
  ) => {
    if (!activeSessionId) {
      if (patch.isTemporary) {
        await handleCreateSession({ isTemporary: true });
      }
      return;
    }
    try {
      const res = await fetch(
        `/api/jarvis/chat/sessions/${encodeURIComponent(activeSessionId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      if (res.ok) {
        const updated = (await res.json()) as ChatSessionDto;
        setSessions((prev) =>
          prev.map((s) =>
            s.id === activeSessionId ? { ...s, ...updated } : s,
          ),
        );
      } else {
        setNotice({ tone: "bad", text: "Could not update session settings." });
      }
    } catch {
      setNotice({ tone: "bad", text: "Network error updating session." });
    }
  };

  const handleRenameSession = async (sessionId: string) => {
    const clean = editingTitle.trim();
    setEditingSessionId(null);
    if (!clean) return;
    try {
      const res = await fetch(
        `/api/jarvis/chat/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: clean }),
        },
      );
      if (res.ok) {
        const updated = (await res.json()) as ChatSessionDto;
        setSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, ...updated } : s)),
        );
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to rename session." });
    }
  };

  const handleTogglePin = async (session: ChatSessionDto) => {
    try {
      const res = await fetch(
        `/api/jarvis/chat/sessions/${encodeURIComponent(session.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: !session.pinned }),
        },
      );
      if (res.ok) {
        await loadSessions(activeSessionId);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to update session." });
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const res = await fetch(
        `/api/jarvis/chat/sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        setSessions(remaining);
        if (activeSessionId === sessionId) {
          const next =
            (remaining[0] as SessionWithListeningDto | undefined) ?? null;
          historyRequest.current?.abort();
          failedDraftsRef.current.clear();
          setMessages([]);
          setActiveSessionId(next?.id ?? null);
          setListeningState(
            next && hasListeningField(next)
              ? normalizeListeningState(next.listeningState)
              : null,
          );
          if (next) {
            await loadMessages(next.id);
          } else {
            setMessages([]);
          }
        }
        void refreshFacts();
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to delete session." });
    }
  };

  const approveFact = async (factId: string) => {
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "confirmed", isActive: true }),
      },
    );
    if (res.ok) void refreshFacts();
  };

  const updateFactContent = async (factId: string, content: string) => {
    const clean = content.trim();
    if (!clean) return;
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: clean, status: "confirmed" }),
      },
    );
    if (res.ok) void refreshFacts();
  };

  const forgetFact = async (factId: string) => {
    const res = await fetch("/api/brain/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memoryId: factId }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: "Fact forgotten from active memory, summaries, and retrieval caches.",
      });
      void refreshFacts();
    }
  };

  const retryFactEmbedding = async (factId: string) => {
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}/retry`,
      { method: "POST" },
    );
    if (res.ok) void refreshFacts();
  };

  const cancelBackgroundTask = async (taskId: string) => {
    const res = await fetch(
      `/api/jarvis/background/${encodeURIComponent(taskId)}/cancel`,
      { method: "POST" },
    );
    if (res.ok || res.status === 409) {
      void refreshBackgroundTasks(activeSessionId);
    }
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
      void loadMessages(activeSessionId);
      void loadSessions(activeSessionId);
      void refreshFacts();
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

    // Clear composer only for composer submissions; restore safely if sending fails
    // without overwriting anything newer the user types while waiting.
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
      sid = await handleCreateSession();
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
        void refreshFacts();
        if (data.backgroundQueued) void refreshBackgroundTasks(sid);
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
  }, [isLoading, loadSessions]);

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

  const filteredSessions = sessionSearch.trim()
    ? sessions.filter((s) =>
        s.title.toLowerCase().includes(sessionSearch.trim().toLowerCase()),
      )
    : sessions;

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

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
    handleCreateSession,
    patchActiveSession,
    setDesktopSidebarOpen,
    setMobileDrawerOpen,
    sessionSearch,
    setSessionSearch,
    filteredSessions,
    activeSessionId,
    editingSessionId,
    handleRenameSession,
    editingTitle,
    setEditingTitle,
    setEditingSessionId,
    selectSession,
    handleTogglePin,
    handleDeleteSession,
    activeSession,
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
    facts,
    factsLoading,
    refreshFacts,
    approveFact,
    updateFactContent,
    forgetFact,
    retryFactEmbedding,
    backgroundTasks,
    refreshBackgroundTasks,
    cancelBackgroundTask,
    listeningState,
    finishListening,
    cancelListening,
    answerPendingNow,
  };
}
export type ChatWorkspace = ReturnType<typeof useChatWorkspace>;
