/**
 * @file page.tsx
 * @description JARVIS Chat Interface — Multi-Session Command Chat with Markdown rendering,
 *              Save-to-Obsidian + Project Linking + AI Memory, Live Voice AI stage,
 *              Agent & Provider/Model selectors, TTS playback, and inline UI action cards.
 */

"use client";
import { RequestActions } from "@/components/jarvis/request-actions";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  MessageSquare,
  Mic,
  MicOff,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  AgentModelBar,
  splitModelSelection,
} from "@/components/jarvis/agent-model-bar";
import { ExecutionTracePanel } from "@/components/jarvis/chat/execution-trace-panel";
import {
  JarvisPageHeader,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { SaveToObsidianDialog } from "@/components/jarvis/shared/save-to-obsidian-dialog";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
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
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";

interface ChatSessionDto {
  id: string;
  title: string;
  agentId: string;
  pinned: boolean;
  archived: boolean;
  messageCount?: number;
  lastMessageAt: string;
  createdAt: string;
}

interface MessageMetadata {
  runId?: string;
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
}

interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  metadata?: MessageMetadata | null;
  createdAt: string;
}

const CHAT_SUGGESTIONS = [
  "Create a project 'Agency Leads' with 2 tasks and ₹5000 budget",
  "Find dental clinics in Bengaluru without a website & save to Obsidian",
  "Do any emails in my Gmail need my attention?",
  "Open browser to apply for jobs on LinkedIn",
] as const;

export default function JarvisChatPage() {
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

  return (
    <div className="relative flex min-h-screen flex-col bg-cd-bg text-cd-text">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-20"
        style={{
          backgroundImage:
            "radial-gradient(rgba(233,233,231,0.16) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />
      <JarvisPageHeader title={assistantName} />

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 gap-4 px-3 py-4 sm:px-6">
        {/* Multi-Session Sidebar */}
        {desktopSidebarOpen || mobileDrawerOpen ? (
          <aside
            className={cn(
              "w-64 shrink-0 flex-col rounded-2xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md",
              desktopSidebarOpen ? "md:flex" : "md:hidden",
              mobileDrawerOpen
                ? "max-md:fixed max-md:inset-y-16 max-md:left-3 max-md:z-40 max-md:flex max-md:shadow-2xl"
                : "max-md:hidden",
            )}
          >
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
                Chat Sessions
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCreateSession()}
                  title="New Chat"
                  className="inline-flex items-center gap-1 rounded-lg bg-cd-btn-bg px-2 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                >
                  <Plus className="size-3" aria-hidden="true" />
                  <span>New</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDesktopSidebarOpen(false);
                    setMobileDrawerOpen(false);
                  }}
                  aria-label="Hide sessions sidebar"
                  className="rounded-lg p-1 text-cd-muted hover:text-cd-text"
                >
                  <PanelLeftClose className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="relative mb-2.5">
              <Search
                className="pointer-events-none absolute top-2.5 left-2.5 size-3 text-cd-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={sessionSearch}
                onChange={(e) => setSessionSearch(e.target.value)}
                placeholder="Search chats…"
                className="w-full rounded-lg border border-cd-line bg-cd-bg/80 py-1.5 pr-2.5 pl-7 font-mono text-3xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
              />
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto pr-0.5">
              {filteredSessions.length === 0 ? (
                <p className="px-2 py-6 text-center font-mono text-3xs text-cd-muted">
                  No chat sessions yet. Click &ldquo;New&rdquo; to start.
                </p>
              ) : (
                filteredSessions.map((s) => {
                  const isActive = s.id === activeSessionId;
                  const isEditing = editingSessionId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={cn(
                        "group flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 transition-colors",
                        isActive
                          ? "border-cd-text bg-cd-bg/90 text-cd-text"
                          : "border-transparent text-cd-muted hover:border-cd-line hover:bg-cd-bg/50 hover:text-cd-text",
                      )}
                    >
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameSession(s.id);
                          }}
                          className="flex flex-1 items-center gap-1"
                        >
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            autoFocus
                            className="min-w-0 flex-1 rounded-sm border border-cd-line bg-cd-surface px-1.5 py-0.5 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label="Save title"
                            className="p-0.5 text-cd-ok"
                          >
                            <Check className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSessionId(null)}
                            aria-label="Cancel rename"
                            className="p-0.5 text-cd-muted"
                          >
                            <X className="size-3" />
                          </button>
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void selectSession(s)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              {s.pinned ? (
                                <Pin
                                  className="size-2.5 shrink-0 text-cd-text"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span className="truncate text-xs font-medium">
                                {s.title}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-3xs text-cd-faint">
                              <span>{s.messageCount ?? 0} msgs</span>
                              <span>·</span>
                              <span>
                                {formatIstTime(s.lastMessageAt) || "recent"}
                              </span>
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => void handleTogglePin(s)}
                              title={s.pinned ? "Unpin" : "Pin"}
                              aria-label={s.pinned ? "Unpin" : "Pin"}
                              className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                            >
                              <Pin className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSessionId(s.id);
                                setEditingTitle(s.title);
                              }}
                              title="Rename"
                              aria-label="Rename"
                              className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                            >
                              <Pencil className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSession(s.id)}
                              title="Delete"
                              aria-label="Delete"
                              className="rounded-sm p-1 text-cd-muted hover:text-cd-bad"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        ) : null}

        {/* Main Chat Pane */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-cd-line pb-3">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setDesktopSidebarOpen(true);
                  setMobileDrawerOpen(true);
                }}
                aria-label="Open sessions sidebar"
                className={cn(
                  "rounded-lg border border-cd-line bg-cd-surface p-1.5 text-cd-text hover:border-cd-text",
                  desktopSidebarOpen ? "md:hidden" : "inline-flex",
                  mobileDrawerOpen && "max-md:hidden",
                )}
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </button>
              <div>
                <p className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
                  Neural Core · Multi-Agent Conversation
                </p>
                <h1 className="text-xl font-semibold tracking-tight text-cd-text">
                  {activeSession ? activeSession.title : "Command Chat"}
                </h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <AgentModelBar
                agentId={agentId}
                onAgentChange={setAgentId}
                modelValue={modelValue}
                onModelChange={setModelValue}
              />
              <button
                type="button"
                onClick={() => setVoiceDrawerOpen((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-3xs uppercase transition-colors",
                  voiceDrawerOpen || voice.voiceState !== "idle"
                    ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                    : "border-cd-line bg-cd-surface text-cd-text hover:border-cd-text",
                )}
              >
                <Mic className="size-3" aria-hidden="true" />
                <span>Voice AI</span>
              </button>
              <Badge
                dot
                tone={
                  isLoading || voice.voiceState === "thinking" ? "ok" : "signal"
                }
              >
                {isLoading || voice.voiceState === "thinking"
                  ? "Routing & executing"
                  : "Ready"}
              </Badge>
              <Link
                href="/today"
                className="inline-flex items-center gap-1 rounded-lg border border-cd-line bg-cd-surface px-2.5 py-1 font-mono text-3xs text-cd-text uppercase no-underline transition-colors hover:border-cd-text"
              >
                <span>Neural Core</span>
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </Link>
            </div>
          </div>

          <JarvisStatusBanner
            notice={notice}
            onDismiss={() => setNotice(null)}
          />

          {voiceDrawerOpen || voice.voiceState !== "idle" ? (
            <div className="mb-4">
              <VoiceStagePanel
                voiceState={voice.voiceState}
                bars={voice.bars}
                interimTranscript={voice.interimTranscript}
                lastTranscript={voice.lastTranscript}
                error={voice.error}
                speakEnabled={voice.speakEnabled}
                liveMode={voice.liveMode}
                pausePhase={voice.pausePhase}
                voiceEngineLabel={voice.voiceEngineLabel}
                liveActionLabel={
                  activeRuns.length > 0 && liveEvents.length > 0
                    ? (() => {
                        const latest = liveEvents[liveEvents.length - 1];
                        return latest?.toolName
                          ? `Executing ${latest.toolName} · ${latest.summary}`
                          : latest?.summary || null;
                      })()
                    : null
                }
                autoSendCapMs={voice.autoSendCapMs}
                captionStatus={voice.captionStatus}
                usingServerTranscription={voice.usingServerTranscription}
                lastEndpointReason={voice.lastEndpointReason}
                onToggleSpeak={() => voice.setSpeakEnabled((s) => !s)}
                onToggleLiveMode={() => voice.setLiveMode((m) => !m)}
                onToggleListening={voice.toggleListening}
                onSendNow={voice.stopListeningAndSend}
                onStopPlayback={voice.stopPlayback}
                onStopAll={voice.stopAll}
                canRetryAudio={voice.canRetryAudio}
                onRetryAudio={voice.retryLastAudio}
                onEditTranscript={voice.editAndResendTranscript}
              />
            </div>
          ) : null}

          <div className="flex-1 space-y-4 overflow-y-auto pb-6">
            {messages.length === 0 ? (
              <div className="py-10">
                <EmptyState
                  icon={<MessageSquare className="size-4" aria-hidden="true" />}
                  title={`Welcome to ${assistantName}`}
                  description="Start a new conversation, speak live hands-free, research businesses or the web, and save any output to Obsidian with project links & AI memory."
                />
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {CHAT_SUGGESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void sendPrompt(q)}
                      className="rounded-full border border-cd-line bg-cd-surface/80 px-3 py-1.5 font-mono text-3xs tracking-wider text-cd-text uppercase transition-colors hover:border-cd-text"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              visibleMessages.map((msg, idx) => {
                const regions = msg.metadata?.regions ?? [];
                const agents = msg.metadata?.agents ?? [];
                const model = msg.metadata?.model;
                const prevUserPrompt =
                  idx > 0 && visibleMessages[idx - 1]?.role === "user"
                    ? visibleMessages[idx - 1]?.content
                    : undefined;
                return (
                  <div
                    key={msg.id}
                    className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div className="max-w-[85%] space-y-1">
                      <div
                        className={`rounded-2xl border px-4 py-3 text-sm/relaxed ${
                          msg.role === "user"
                            ? "rounded-tr-sm border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                            : "rounded-tl-sm border-cd-line bg-cd-surface/90 text-cd-text backdrop-blur-md"
                        }`}
                      >
                        {msg.role === "user" ? (
                          <p className="whitespace-pre-wrap">{msg.content}</p>
                        ) : (
                          <>
                            <JarvisMarkdown content={msg.content} />
                            <RequestActions
                              text={msg.content}
                              busy={isLoading}
                              latest={idx === visibleMessages.length - 1}
                              send={(prompt) => void sendPrompt(prompt)}
                            />
                          </>
                        )}
                        {msg.role === "assistant" &&
                        msg.metadata?.clarificationOptions &&
                        msg.metadata.clarificationOptions.length > 0 ? (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {msg.metadata.clarificationOptions.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={isLoading}
                                onClick={() => void sendPrompt(opt)}
                                className="rounded-full border border-cd-line-strong bg-cd-bg/80 px-2.5 py-1 text-left font-mono text-3xs text-cd-text transition-colors hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink disabled:opacity-50"
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        ) : null}
                        {msg.role === "assistant" && msg.metadata?.runId ? (
                          <ExecutionTracePanel
                            events={liveEvents.filter(
                              (e) => e.runId === msg.metadata?.runId,
                            )}
                          />
                        ) : null}
                        {msg.metadata?.researchArtifactId && (
                          <Link
                            className="inline-flex items-center gap-1 text-sm underline"
                            href={`/artifacts?id=${encodeURIComponent(msg.metadata.researchArtifactId)}`}
                          >
                            Open saved research
                            <ArrowUpRight
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Link>
                        )}
                        {msg.role === "assistant" && msg.metadata ? (
                          <TurnActionCards
                            proposals={msg.metadata.proposals}
                            browserChoice={msg.metadata.browserChoice}
                            browserLaunched={msg.metadata.browserLaunched}
                            notesSaved={msg.metadata.notesSaved}
                            skillSuggestion={msg.metadata.skillSuggestion}
                            jobListings={msg.metadata.jobListings}
                            mediaAction={msg.metadata.mediaAction}
                            onPrompt={(prompt) => void sendPrompt(prompt)}
                            onStateUpdated={() =>
                              void loadMessages(activeSessionId)
                            }
                          />
                        ) : null}
                      </div>
                      <div
                        className={`flex flex-wrap items-center gap-1.5 font-mono text-3xs text-cd-muted ${
                          msg.role === "user" ? "justify-end" : "justify-start"
                        }`}
                      >
                        <span>
                          {msg.role === "user" ? "You" : assistantName}
                        </span>
                        <span>·</span>
                        <span>
                          {formatIstTime(msg.createdAt) ||
                            new Date(msg.createdAt).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                        </span>
                        {agents.length > 0 ? (
                          <span className="rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-text">
                            {agents.join(" + ")}
                          </span>
                        ) : null}
                        {model ? (
                          <span className="rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-text-soft">
                            {model}
                          </span>
                        ) : null}
                        {regions.length > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted">
                            <Sparkles className="size-2.5" aria-hidden="true" />
                            {regions.join(" → ")}
                          </span>
                        ) : null}
                        {msg.role === "assistant" ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void voice.speakText(msg.content)}
                              title="Read aloud"
                              aria-label="Read reply aloud"
                              className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted hover:border-cd-text hover:text-cd-text"
                            >
                              <Volume2
                                className="size-2.5"
                                aria-hidden="true"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSaveDialogTarget({
                                  messageId: msg.id,
                                  content: msg.content,
                                  promptHint: prevUserPrompt,
                                })
                              }
                              title="Save to Obsidian & AI Memory"
                              className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted hover:border-cd-text hover:text-cd-text"
                            >
                              <BookOpen
                                className="size-2.5"
                                aria-hidden="true"
                              />
                              <span>Save to Obsidian</span>
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {isLoading || voice.voiceState === "thinking" ? (
              <div className="flex justify-start">
                <div className="w-full max-w-[85%] space-y-2">
                  {(() => {
                    const liveText =
                      (activeSessionId
                        ? streamingReplies[activeSessionId]
                        : undefined) ||
                      (activeRuns[0]?.id
                        ? streamingReplies[activeRuns[0].id]
                        : undefined);
                    return liveText ? (
                      <div className="rounded-2xl rounded-tl-sm border border-cd-line bg-cd-surface/90 px-4 py-3 text-sm/relaxed text-cd-text backdrop-blur-md">
                        <JarvisMarkdown content={liveText} />
                      </div>
                    ) : null;
                  })()}
                  <ExecutionTracePanel
                    isLive
                    connected={sseConnected}
                    events={
                      activeRuns[0]?.id
                        ? liveEvents.filter(
                            (e) => e.runId === activeRuns[0]?.id,
                          )
                        : liveEvents.slice(turnEventOffset)
                    }
                  />
                </div>
              </div>
            ) : null}
            <div ref={messagesEndRef} />
          </div>

          <div className="sticky bottom-0 border-t border-cd-line bg-cd-bg/90 pt-4 pb-2 backdrop-blur-md">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendPrompt(input);
              }}
              className="flex gap-2.5"
            >
              <button
                type="button"
                onClick={() => {
                  setVoiceDrawerOpen(true);
                  voice.toggleListening();
                }}
                title={
                  voice.voiceState === "listening"
                    ? "Stop & send voice"
                    : "Speak message (Live VAD)"
                }
                aria-label="Toggle voice recording"
                className={cn(
                  "inline-flex shrink-0 items-center justify-center rounded-xl border px-3.5 py-3 transition-colors",
                  voice.voiceState === "listening"
                    ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                    : "border-cd-line bg-cd-surface text-cd-text hover:border-cd-text",
                )}
              >
                {voice.voiceState === "listening" ? (
                  <MicOff className="size-4" aria-hidden="true" />
                ) : (
                  <Mic className="size-4" aria-hidden="true" />
                )}
              </button>
              {voice.lastTranscript &&
                !input &&
                voice.voiceState === "idle" && (
                  <button
                    type="button"
                    className="rounded-lg border border-cd-line p-2 text-xs text-cd-muted"
                    onClick={() => setInput(voice.lastTranscript)}
                  >
                    Edit last transcript
                  </button>
                )}
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendPrompt(input);
                  }
                }}
                placeholder={`Message ${assistantName}… (Enter to send, or tap Mic for live voice)`}
                disabled={isLoading}
                rows={1}
                className="max-h-36 min-w-0 flex-1 resize-none rounded-xl border border-cd-line bg-cd-surface px-4 py-3 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
              />
              {isLoading ? (
                <button
                  type="button"
                  onClick={stopExecution}
                  title="Stop AI execution (Esc)"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cd-text bg-cd-surface px-5 py-3 text-xs font-semibold text-cd-text transition-colors hover:bg-cd-btn-bg hover:text-cd-btn-ink"
                >
                  <Square
                    className="size-3.5 fill-current"
                    aria-hidden="true"
                  />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-5 py-3 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  <span>Send</span>
                </button>
              )}
            </form>
          </div>
        </main>
      </div>

      <SaveToObsidianDialog
        open={Boolean(saveDialogTarget)}
        content={saveDialogTarget?.content ?? ""}
        promptHint={saveDialogTarget?.promptHint}
        onClose={() => setSaveDialogTarget(null)}
        onSaved={(saved) => {
          if (!saveDialogTarget) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === saveDialogTarget.messageId
                ? {
                    ...m,
                    metadata: {
                      ...m.metadata,
                      notesSaved: [
                        ...(m.metadata?.notesSaved ?? []),
                        {
                          relativePath: saved.relativePath,
                          projectLink: saved.projectTitle
                            ? { projectTitle: saved.projectTitle }
                            : null,
                        },
                      ],
                    },
                  }
                : m,
            ),
          );
        }}
      />
    </div>
  );
}
