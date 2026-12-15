/**
 * @file page.tsx
 * @description JARVIS Chat Interface — Multi-Agent Command Chat with Voice AI stage,
 *              Agent & Provider/Model selectors, TTS playback, and inline UI approval,
 *              browser runtime selection, Obsidian note links, and skill creation cards.
 */

"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Volume2,
} from "lucide-react";
import {
  AgentModelBar,
  splitModelSelection,
} from "@/components/jarvis/agent-model-bar";
import {
  JarvisPageHeader,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";

interface MessageMetadata {
  runId?: string;
  agents?: string[];
  regions?: string[];
  model?: string;
  proposals?: TurnProposalDto[];
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  skillSuggestion?: SkillSuggestionDto | null;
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
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [assistantName, setAssistantName] = useState("JARVIS");
  const [agentId, setAgentId] = useState("auto");
  const [modelValue, setModelValue] = useState("");
  const [voiceDrawerOpen, setVoiceDrawerOpen] = useState(false);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const tempSeqRef = useRef(0);

  const loadMessages = useCallback(async () => {
    try {
      const [msgRes, setRes] = await Promise.all([
        fetch("/api/jarvis/messages?limit=100", { cache: "no-store" }),
        fetch("/api/jarvis/settings", { cache: "no-store" }),
      ]);
      if (msgRes.ok) setMessages((await msgRes.json()) as Message[]);
      if (setRes.ok) {
        const s = (await setRes.json()) as { assistantName?: string };
        if (s.assistantName) setAssistantName(s.assistantName);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to load conversation history." });
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/jarvis/messages?limit=100", { cache: "no-store" }),
      fetch("/api/jarvis/settings", { cache: "no-store" }),
    ])
      .then(async ([msgRes, setRes]) => {
        if (!active) return;
        if (msgRes.ok) setMessages((await msgRes.json()) as Message[]);
        if (setRes.ok) {
          const s = (await setRes.json()) as { assistantName?: string };
          if (s.assistantName) setAssistantName(s.assistantName);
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

  const { providerOverride, modelOverride } = splitModelSelection(modelValue);

  const voice = useJarvisVoice({
    agentId,
    providerOverride,
    modelOverride,
    autoSpeak: true,
    onTurnResult: () => {
      void loadMessages();
    },
  });

  const sendPrompt = async (rawPrompt: string) => {
    const userMessage = rawPrompt.trim();
    if (!userMessage || isLoading) return;

    setInput("");
    setIsLoading(true);
    setNotice(null);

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

    try {
      const res = await fetch("/api/jarvis/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: userMessage,
          saveMessages: true,
          agentId,
          providerOverride,
          modelOverride,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          messageId?: string;
          runId?: string;
          reply: string;
          agents?: string[];
          regions?: string[];
          model?: string;
          proposals?: TurnProposalDto[];
          browserChoice?: BrowserChoiceDto | null;
          browserLaunched?: BrowserLaunchedDto | null;
          notesSaved?: SavedNoteDto[];
          skillSuggestion?: SkillSuggestionDto | null;
        };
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
              proposals: data.proposals,
              browserChoice: data.browserChoice,
              browserLaunched: data.browserLaunched,
              notesSaved: data.notesSaved,
              skillSuggestion: data.skillSuggestion,
            },
            createdAt: new Date().toISOString(),
          },
        ]);
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        setNotice({ tone: "bad", text: "Turn execution failed. Try again." });
      }
    } catch {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setNotice({ tone: "bad", text: "Network error sending message." });
    } finally {
      setIsLoading(false);
    }
  };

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

      <main className="relative z-10 mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-cd-line pb-3">
          <div>
            <p className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
              Neural Core · Multi-Agent Conversation
            </p>
            <h1 className="text-xl font-semibold tracking-tight text-cd-text">
              Command Chat
            </h1>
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

        <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

        {voiceDrawerOpen || voice.voiceState !== "idle" ? (
          <div className="mb-4">
            <VoiceStagePanel
              voiceState={voice.voiceState}
              bars={voice.bars}
              interimTranscript={voice.interimTranscript}
              lastTranscript={voice.lastTranscript}
              error={voice.error}
              speakEnabled={voice.speakEnabled}
              onToggleSpeak={() => voice.setSpeakEnabled((s) => !s)}
              onToggleListening={voice.toggleListening}
              onStopPlayback={voice.stopPlayback}
            />
          </div>
        ) : null}

        <div className="flex-1 space-y-4 overflow-y-auto pb-6">
          {messages.length === 0 ? (
            <div className="py-10">
              <EmptyState
                icon={<MessageSquare className="size-4" aria-hidden="true" />}
                title={`Welcome to ${assistantName}`}
                description="Select Auto (Orchestrator) or any specialist sub-agent, speak or type, approve Life OS & Finance changes inline, and launch browsers or Obsidian workflows."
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
            messages.map((msg) => {
              const regions = msg.metadata?.regions ?? [];
              const agents = msg.metadata?.agents ?? [];
              const model = msg.metadata?.model;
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
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                      {msg.role === "assistant" && msg.metadata ? (
                        <TurnActionCards
                          proposals={msg.metadata.proposals}
                          browserChoice={msg.metadata.browserChoice}
                          browserLaunched={msg.metadata.browserLaunched}
                          notesSaved={msg.metadata.notesSaved}
                          skillSuggestion={msg.metadata.skillSuggestion}
                          onStateUpdated={() => void loadMessages()}
                        />
                      ) : null}
                    </div>
                    <div
                      className={`flex flex-wrap items-center gap-1.5 font-mono text-3xs text-cd-muted ${
                        msg.role === "user" ? "justify-end" : "justify-start"
                      }`}
                    >
                      <span>{msg.role === "user" ? "You" : assistantName}</span>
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
                        <button
                          type="button"
                          onClick={() => void voice.speakText(msg.content)}
                          title="Read aloud"
                          aria-label="Read reply aloud"
                          className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted hover:border-cd-text hover:text-cd-text"
                        >
                          <Volume2 className="size-2.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          )}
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
                  : "Speak message"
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
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendPrompt(input);
                }
              }}
              placeholder={`Message ${assistantName}… (Enter to send, or tap Mic to speak)`}
              disabled={isLoading}
              rows={1}
              className="max-h-36 min-w-0 flex-1 resize-none rounded-xl border border-cd-line bg-cd-surface px-4 py-3 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-5 py-3 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-3.5" aria-hidden="true" />
              )}
              <span>{isLoading ? "Thinking" : "Send"}</span>
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
