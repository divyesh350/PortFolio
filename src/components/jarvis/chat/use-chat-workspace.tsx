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
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatSessionDto, Message } from "./chat-model";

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
  const tempSeqRef = useRef(0);
  const turnAbortRef = useRef<AbortController | null>(null);

  const {
    activeRuns,
    events: liveEvents,
    streamingReplies,
    skillSuggestions,
    clearStreamingReply,
    connected: sseConnected,
  } = useJarvisLiveStream();

  const loadSessions = useCallback(async (preferredId?: string | null) => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        cache: "no-store",
      });
      if (!res.ok) return null;
      const list = (await res.json()) as ChatSessionDto[];
      setSessions(list);
      const targetId =
        preferredId && list.some((s) => s.id === preferredId)
          ? preferredId
          : (list[0]?.id ?? null);
      setActiveSessionId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : targetId,
      );
      return targetId;
    } catch {
      return null;
    }
  }, []);

  const loadMessages = useCallback(
    async (sessionIdParam?: string | null) => {
      const sid = sessionIdParam ?? activeSessionId;
      try {
        const qs = new URLSearchParams({ limit: "100" });
        if (sid) qs.set("sessionId", sid);
        const msgRes = await fetch(`/api/jarvis/messages?${qs.toString()}`, {
          cache: "no-store",
        });
        if (msgRes.ok) setMessages((await msgRes.json()) as Message[]);
      } catch {
        setNotice({
          tone: "bad",
          text: "Failed to load conversation history.",
        });
      }
    },
    [activeSessionId],
  );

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
            voiceFallbackConfig?: {
              speechLocale?: string;
              turnDetection?: { silenceDurationMs?: number };
              liveCall?: typeof DEFAULT_LIVE_CALL_CONFIG;
            };
          };
          if (s.assistantName) setAssistantName(s.assistantName);
          const vc = s.voiceFallbackConfig ?? {};
          setVoicePrefs({
            speechLocale: vc.speechLocale ?? "en-IN",
            silenceDurationMs: vc.turnDetection?.silenceDurationMs ?? 700,
            voiceCallAutoSend: s.voiceCallAutoSend ?? true,
            liveCall: {
              ...DEFAULT_LIVE_CALL_CONFIG,
              ...vc.liveCall,
            },
          });
        }
        if (sessRes.ok) {
          const list = (await sessRes.json()) as ChatSessionDto[];
          setSessions(list);
          const first = list[0];
          if (first) {
            setActiveSessionId(first.id);
            const msgRes = await fetch(
              `/api/jarvis/messages?limit=100&sessionId=${encodeURIComponent(first.id)}`,
              { cache: "no-store" },
            );
            if (active && msgRes.ok) {
              setMessages((await msgRes.json()) as Message[]);
            }
          } else {
            const msgRes = await fetch("/api/jarvis/messages?limit=100", {
              cache: "no-store",
            });
            if (active && msgRes.ok) {
              setMessages((await msgRes.json()) as Message[]);
            }
          }
        }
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
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const selectSession = async (session: ChatSessionDto) => {
    setActiveSessionId(session.id);
    setAgentId(session.agentId || "auto");
    await loadMessages(session.id);
  };

  const handleCreateSession = async (): Promise<string | null> => {
    try {
      const res = await fetch("/api/jarvis/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "New Chat", agentId }),
      });
      if (!res.ok) return null;
      const created = (await res.json()) as ChatSessionDto;
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setMessages([]);
      return created.id;
    } catch {
      setNotice({ tone: "bad", text: "Failed to create chat session." });
      return null;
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
          const next = remaining[0] ?? null;
          setActiveSessionId(next?.id ?? null);
          if (next) {
            await loadMessages(next.id);
          } else {
            setMessages([]);
          }
        }
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to delete session." });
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
      void loadMessages(activeSessionId);
      void loadSessions(activeSessionId);
    },
  });

  const stopExecution = useCallback(() => {
    const hadTurn = Boolean(turnAbortRef.current);
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    voice.stopAll();
    if (hadTurn) {
      setIsLoading(false);
      setNotice({ tone: "ok", text: "Execution stopped." });
      void fetch("/api/jarvis/runs/cancel-active", { method: "POST" }).catch(
        () => {},
      );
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

  const sendPrompt = async (rawPrompt: string) => {
    const userMessage = rawPrompt.trim();
    if (!userMessage || isLoading) return;

    setInput("");
    setIsLoading(true);
    setTurnEventOffset(liveEvents.length);
    setNotice(null);

    let sid = activeSessionId;
    if (!sid) {
      sid = await handleCreateSession();
    }
    if (sid) clearStreamingReply(sid);

    tempSeqRef.current += 1;
    const tempId = `temp-${tempSeqRef.current}`;
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        role: "user",
        content: userMessage,
        createdAt: new Date().toISOString(),
      },
    ]);

    turnAbortRef.current?.abort();
    const ctrl = new AbortController();
    turnAbortRef.current = ctrl;

    try {
      const res = await fetch("/api/jarvis/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: userMessage,
          saveMessages: true,
          agentId,
          sessionId: sid,
          providerOverride,
          modelOverride,
        }),
        signal: ctrl.signal,
      });

      if (res.ok) {
        const data = (await res.json()) as {
          messageId?: string;
          runId?: string;
          reply: string;
          cancelled?: boolean;
          agents?: string[];
          regions?: string[];
          model?: string;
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
        };
        if (data.cancelled || ctrl.signal.aborted) {
          return;
        }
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
        setMessages((prev) => [
          ...prev,
          {
            id: data.messageId ?? `assistant-${tempSeqRef.current}`,
            role: "assistant",
            content: data.reply,
            metadata: {
              runId: data.runId,
              agents: data.agents,
              regions: data.regions,
              model: data.model,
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
            createdAt: new Date().toISOString(),
          },
        ]);
        void loadSessions(sid);
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        setNotice({ tone: "bad", text: "Turn execution failed. Try again." });
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setNotice({ tone: "bad", text: "Network error sending message." });
    } finally {
      if (turnAbortRef.current === ctrl) {
        turnAbortRef.current = null;
      }
      setIsLoading(false);
    }
  };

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
    visibleMessages,
    loadMessages,
    setSaveDialogTarget,
    streamingReplies,
    sseConnected,
    turnEventOffset,
    messagesEndRef,
    input,
    setInput,
    stopExecution,
    saveDialogTarget,
    setMessages,
  };
}
export type ChatWorkspace = ReturnType<typeof useChatWorkspace>;
