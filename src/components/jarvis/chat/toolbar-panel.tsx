import { AgentModelBar } from "@/components/jarvis/agent-model-bar";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import { ArrowUpRight, Mic, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import type { ChatWorkspace } from "./use-chat-workspace";
export default function ToolbarPanel({
  setDesktopSidebarOpen,
  setMobileDrawerOpen,
  desktopSidebarOpen,
  mobileDrawerOpen,
  activeSession,
  agentId,
  setAgentId,
  modelValue,
  setModelValue,
  setVoiceDrawerOpen,
  voiceDrawerOpen,
  voice,
  isLoading,
}: ChatWorkspace) {
  return (
    <>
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
    </>
  );
}
