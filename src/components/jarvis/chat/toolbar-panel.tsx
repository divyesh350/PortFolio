"use client";

import {
  Brain,
  Mic,
  PanelLeftOpen,
  PanelRightOpen,
  ShieldOff,
} from "lucide-react";
import { AgentModelBar } from "@/components/jarvis/agent-model-bar";
import { cn } from "@/lib/cn";
import { useChatUiStore } from "./chat-ui-store";
import type { ChatWorkspace } from "./use-chat-workspace";

export default function ToolbarPanel({
  setDesktopSidebarOpen,
  setMobileDrawerOpen,
  desktopSidebarOpen,
  mobileDrawerOpen,
  activeSession,
  patchActiveSession,
  agentId,
  setAgentId,
  modelValue,
  setModelValue,
  setVoiceDrawerOpen,
  voiceDrawerOpen,
  voice,
  isLoading,
  facts,
  backgroundTasks,
}: ChatWorkspace) {
  const contextDrawerOpen = useChatUiStore((s) => s.contextDrawerOpen);
  const setTab = useChatUiStore((s) => s.setContextDrawerTab);
  const toggleContextDrawer = useChatUiStore((s) => s.toggleContextDrawer);
  const needsReviewCount = facts.filter(
    (f) => f.status === "needs_review",
  ).length;
  const activeBgCount = backgroundTasks.filter((t) =>
    ["Queued", "Running"].includes(t.state),
  ).length;
  const isTemp = Boolean(activeSession?.isTemporary);
  const memOn = activeSession ? activeSession.memoryEnabled !== false : true;

  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-cd-line pb-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setDesktopSidebarOpen(true);
            setMobileDrawerOpen(true);
          }}
          aria-label="Open sessions sidebar"
          className={cn(
            "min-h-9 min-w-9 items-center justify-center rounded-lg border border-cd-line bg-cd-surface p-1.5 text-cd-text hover:border-cd-text",
            desktopSidebarOpen ? "md:hidden" : "inline-flex",
            mobileDrawerOpen && "max-md:hidden",
          )}
        >
          <PanelLeftOpen className="size-4" aria-hidden="true" />
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-cd-text">
            {activeSession ? activeSession.title : "New conversation"}
          </h1>
          <p className="font-mono text-3xs text-cd-muted">
            {isLoading || voice.voiceState === "thinking"
              ? "Working…"
              : isTemp
                ? "Temporary chat · memory off"
                : !memOn
                  ? "Memory paused for this thread"
                  : activeBgCount > 0
                    ? `${activeBgCount} background task${activeBgCount === 1 ? "" : "s"} running`
                    : "Ready"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <details className="relative">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center rounded-lg border border-cd-line bg-cd-surface px-2.5 font-mono text-3xs text-cd-muted uppercase hover:border-cd-text hover:text-cd-text">
            Controls
          </summary>
          <div className="absolute right-0 z-30 mt-1.5 flex w-72 flex-col gap-2 rounded-xl border border-cd-line-strong bg-cd-surface p-3 shadow-xl">
            <AgentModelBar
              agentId={agentId}
              onAgentChange={setAgentId}
              modelValue={modelValue}
              onModelChange={setModelValue}
            />
            <div className="flex flex-wrap gap-1.5 border-t border-cd-line pt-2">
              <button
                type="button"
                onClick={() =>
                  void patchActiveSession({ isTemporary: !isTemp })
                }
                className={cn(
                  "inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 font-mono text-3xs uppercase",
                  isTemp
                    ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                    : "border-cd-line text-cd-muted hover:text-cd-text",
                )}
              >
                <ShieldOff className="size-3" aria-hidden="true" />
                <span>{isTemp ? "Temp: On" : "Temp Chat"}</span>
              </button>
              <button
                type="button"
                disabled={isTemp}
                onClick={() =>
                  void patchActiveSession({ memoryEnabled: !memOn })
                }
                className={cn(
                  "inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 font-mono text-3xs uppercase disabled:opacity-40",
                  memOn && !isTemp
                    ? "border-cd-line text-cd-text"
                    : "border-cd-line-strong text-cd-muted",
                )}
              >
                <Brain className="size-3" aria-hidden="true" />
                <span>{memOn && !isTemp ? "Memory: On" : "Memory: Off"}</span>
              </button>
            </div>
          </div>
        </details>

        <button
          type="button"
          onClick={() => setVoiceDrawerOpen((v) => !v)}
          aria-label="Toggle voice stage"
          className={cn(
            "inline-flex min-h-9 items-center gap-1 rounded-lg border px-2.5 font-mono text-3xs uppercase transition-colors",
            voiceDrawerOpen || voice.voiceState !== "idle"
              ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
              : "border-cd-line bg-cd-surface text-cd-muted hover:border-cd-text hover:text-cd-text",
          )}
        >
          <Mic className="size-3" aria-hidden="true" />
          <span className="max-sm:hidden">Voice</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!contextDrawerOpen) setTab("agents");
            toggleContextDrawer();
          }}
          aria-pressed={contextDrawerOpen}
          className={cn(
            "inline-flex min-h-9 items-center gap-1 rounded-lg border px-2.5 font-mono text-3xs uppercase transition-colors",
            contextDrawerOpen
              ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
              : "border-cd-line bg-cd-surface text-cd-muted hover:border-cd-text hover:text-cd-text",
          )}
        >
          <PanelRightOpen className="size-3" aria-hidden="true" />
          <span>Work</span>
          {needsReviewCount > 0 || activeBgCount > 0 ? (
            <span className="ml-0.5 rounded-full bg-cd-surface-3 px-1.5 text-cd-text">
              {needsReviewCount + activeBgCount}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
