"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type { AgentTaskItem } from "@/components/jarvis/shared/agent-activity-card";
import type { FallbackConfig } from "@/lib/voice-provider";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";
import {
  reconcilePersistedMessages,
  sanitizeErrorMessage,
} from "./chat-limits";
import type { ChatSessionDto, Message } from "./chat-model";
import {
  abortInFlightHistory,
  nextSessionAfterDelete,
  restoreSessionAfterHardRefresh,
  shouldApplyHistoryResponse,
} from "./chat-session-switch";
import {
  hasListeningField,
  normalizeListeningState,
  type ListeningStateDto,
} from "./chat-listening";

export type SessionWithListeningDto = ChatSessionDto & {
  listeningState?: ListeningStateDto | null;
};

export interface ChatSessionBindings {
  agentId: string;
  setAgentId: (id: string) => void;
  setNotice: (notice: JarvisBannerNotice | null) => void;
  setAssistantName: (name: string) => void;
  setVoicePrefs: (prefs: {
    profile: Partial<FallbackConfig>;
    speechLocale: string;
    silenceDurationMs: number;
    voiceCallAutoSend: boolean;
    liveCall: typeof DEFAULT_LIVE_CALL_CONFIG;
  }) => void;
  refreshFacts: () => Promise<void>;
  refreshBackgroundTasks: (sid?: string | null) => Promise<void>;
  setBackgroundTasks: Dispatch<SetStateAction<AgentTaskItem[]>>;
  resetVisibleCount: () => void;
  setPinnedToBottom: (value: boolean) => void;
  failedDraftsRef: MutableRefObject<Map<string, Message>>;
  draftTurnIdRef: MutableRefObject<string | null>;
  activeSessionRef: MutableRefObject<string | null>;
}

export function useChatSessions(bindings: ChatSessionBindings) {
  const bindingsRef = useRef(bindings);
  useEffect(() => {
    bindingsRef.current = bindings;
  }, [bindings]);

  const [sessions, setSessions] = useState<ChatSessionDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionSearch, setSessionSearch] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [listeningState, setListeningState] =
    useState<ListeningStateDto | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    bindingsRef.current.activeSessionRef.current = activeSessionId;
  }, [activeSessionId]);

  const loadSessions = useCallback(async (preferredId?: string | null) => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        cache: "no-store",
      });
      if (!res.ok) return null;
      const list = (await res.json()) as SessionWithListeningDto[];
      setSessions(list);
      const restored = restoreSessionAfterHardRefresh(
        list,
        preferredId ?? bindingsRef.current.activeSessionRef.current,
      );
      const targetId = restored?.id ?? null;
      const resolvedId = bindingsRef.current.activeSessionRef.current;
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

  const loadMessages = useCallback(async (sessionIdParam?: string | null) => {
    const sid = sessionIdParam ?? bindingsRef.current.activeSessionRef.current;
    const controller = abortInFlightHistory(historyRequest.current);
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
      if (!shouldApplyHistoryResponse(controller, historyRequest.current)) {
        return;
      }
      const localFailed = Array.from(
        bindingsRef.current.failedDraftsRef.current.values(),
      );
      setMessages(reconcilePersistedMessages(persisted, localFailed));
    } catch {
      if (controller.signal.aborted) return;
      bindingsRef.current.setNotice({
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
          if (s.assistantName) {
            bindingsRef.current.setAssistantName(s.assistantName);
          }
          const vc = s.voiceFallbackConfig ?? {};
          bindingsRef.current.setVoicePrefs({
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
        if (!active || bindingsRef.current.activeSessionRef.current) return;
        if (!sessRes.ok) throw new Error(String(sessRes.status));
        const list = (await sessRes.json()) as SessionWithListeningDto[];
        if (!active || bindingsRef.current.activeSessionRef.current) return;
        setSessions(list);
        const first = restoreSessionAfterHardRefresh(list, null);
        if (first) {
          setActiveSessionId(first.id);
          if (hasListeningField(first)) {
            setListeningState(normalizeListeningState(first.listeningState));
          }
          void bindingsRef.current.refreshBackgroundTasks(first.id);
        }
        await loadMessages(first?.id);
        if (active) void bindingsRef.current.refreshFacts();
      })
      .catch(() => {
        if (active) {
          bindingsRef.current.setNotice({
            tone: "bad",
            text: "Failed to load conversation history.",
          });
        }
      });
    return () => {
      active = false;
      historyRequest.current?.abort();
    };
  }, [loadMessages]);

  const selectSession = async (session: SessionWithListeningDto) => {
    bindingsRef.current.failedDraftsRef.current.clear();
    bindingsRef.current.draftTurnIdRef.current = null;
    bindingsRef.current.resetVisibleCount();
    bindingsRef.current.setPinnedToBottom(true);
    setMessages([]);
    setActiveSessionId(session.id);
    bindingsRef.current.setAgentId(session.agentId || "auto");
    setListeningState(
      hasListeningField(session)
        ? normalizeListeningState(session.listeningState)
        : null,
    );
    await loadMessages(session.id);
    void bindingsRef.current.refreshBackgroundTasks(session.id);
  };

  const handleCreateSession = async (createOpts?: {
    isTemporary?: boolean;
  }): Promise<string | null> => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: createOpts?.isTemporary ? "Temporary Chat" : "New Chat",
          agentId: bindingsRef.current.agentId,
          isTemporary: Boolean(createOpts?.isTemporary),
          memoryEnabled: !createOpts?.isTemporary,
        }),
      });
      if (!res.ok) {
        bindingsRef.current.setNotice({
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
      bindingsRef.current.failedDraftsRef.current.clear();
      setActiveSessionId(created.id);
      setMessages([]);
      bindingsRef.current.setBackgroundTasks([]);
      setListeningState(null);
      bindingsRef.current.resetVisibleCount();
      return created.id;
    } catch {
      bindingsRef.current.setNotice({
        tone: "bad",
        text: "Failed to create chat session.",
      });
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
        bindingsRef.current.setNotice({
          tone: "bad",
          text: "Could not update session settings.",
        });
      }
    } catch {
      bindingsRef.current.setNotice({
        tone: "bad",
        text: "Network error updating session.",
      });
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
      bindingsRef.current.setNotice({
        tone: "bad",
        text: "Failed to rename session.",
      });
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
      bindingsRef.current.setNotice({
        tone: "bad",
        text: "Failed to update session.",
      });
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const res = await fetch(
        `/api/jarvis/chat/sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        const { remaining, nextActive, switched } = nextSessionAfterDelete(
          sessions,
          sessionId,
          activeSessionId,
        );
        setSessions(remaining);
        if (switched) {
          historyRequest.current?.abort();
          bindingsRef.current.failedDraftsRef.current.clear();
          setMessages([]);
          setActiveSessionId(nextActive?.id ?? null);
          const next = nextActive as SessionWithListeningDto | null;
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
        void bindingsRef.current.refreshFacts();
      }
    } catch {
      bindingsRef.current.setNotice({
        tone: "bad",
        text: "Failed to delete session.",
      });
    }
  };

  const filteredSessions = sessionSearch.trim()
    ? sessions.filter((s) =>
        s.title.toLowerCase().includes(sessionSearch.trim().toLowerCase()),
      )
    : sessions;
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  return {
    sessions,
    setSessions,
    activeSessionId,
    setActiveSessionId,
    historyRequest,
    sessionSearch,
    setSessionSearch,
    editingSessionId,
    setEditingSessionId,
    editingTitle,
    setEditingTitle,
    messages,
    setMessages,
    listeningState,
    setListeningState,
    loadSessions,
    loadMessages,
    selectSession,
    handleCreateSession,
    patchActiveSession,
    handleRenameSession,
    handleTogglePin,
    handleDeleteSession,
    filteredSessions,
    activeSession,
  };
}
