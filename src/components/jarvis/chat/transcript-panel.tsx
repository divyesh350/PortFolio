"use client";

import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  MessageSquare,
  Pencil,
  RotateCcw,
  Volume2,
} from "lucide-react";
import { ExecutionTracePanel } from "@/components/jarvis/chat/execution-trace-panel";
import { RequestActions } from "@/components/jarvis/request-actions";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import type { AdaptiveData } from "@/lib/jarvis/adaptive-data";
import { AdaptiveBlockRenderer } from "@/components/jarvis/shared/adaptive-block-renderer";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { SwarmPanel } from "@/components/jarvis/shared/swarm-panel";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";
import { countCodePoints, isLongPaste, windowMessages } from "./chat-limits";
import {
  CHAT_SUGGESTIONS,
  type MemoryReceiptDto,
  type Message,
} from "./chat-model";
import { useChatUiStore } from "./chat-ui-store";
import type { ChatWorkspace } from "./use-chat-workspace";

function MemoryReceiptBadge({
  receipt,
  onOpenMemory,
}: {
  receipt: MemoryReceiptDto | null | undefined;
  onOpenMemory: () => void;
}) {
  if (!receipt) return null;
  const saved = receipt.savedCount ?? 0;
  const review = receipt.needsReviewCount ?? 0;
  const failed = receipt.failedCount ?? 0;
  if (saved === 0 && review === 0 && failed === 0) {
    if (receipt.reason === "temporary_chat") {
      return (
        <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted">
          Temporary · not saved
        </span>
      );
    }
    if (receipt.reason === "memory_disabled") {
      return (
        <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted">
          Memory paused
        </span>
      );
    }
    return null;
  }
  const parts: string[] = [];
  if (saved > 0) parts.push(`${saved} saved`);
  if (review > 0) parts.push(`${review} review`);
  if (failed > 0) parts.push(`${failed} failed`);
  if (
    receipt.embeddingStatus === "embedding_failed" ||
    receipt.embeddingStatus === "failed"
  ) {
    parts.push("embed pending");
  }
  return (
    <button
      type="button"
      onClick={onOpenMemory}
      className={cn(
        "rounded-sm border px-1.5 py-0.5 font-mono text-3xs transition-colors hover:border-cd-text",
        failed > 0
          ? "border-cd-bad/50 text-cd-bad"
          : review > 0
            ? "border-cd-line-strong text-cd-text"
            : "border-cd-ok/40 text-cd-ok",
      )}
    >
      Memory: {parts.join(" · ")}
    </button>
  );
}

function LongPasteCard({
  id,
  content,
  scrollContainerRef,
}: {
  id: string;
  content: string;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const expanded = useChatUiStore((s) => Boolean(s.expandedPasteIds[id]));
  const toggleExpanded = useChatUiStore((s) => s.togglePasteExpanded);
  const [copied, setCopied] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const prevTopRef = useRef<number | null>(null);

  // Preserve reading scroll offset when toggling a long pasted card open or closed.
  useLayoutEffect(() => {
    const prevTop = prevTopRef.current;
    const scroller = scrollContainerRef.current;
    if (prevTop !== null && scroller && cardRef.current) {
      const delta = cardRef.current.getBoundingClientRect().top - prevTop;
      if (Math.abs(delta) > 2) scroller.scrollTop += delta;
    }
    prevTopRef.current = null;
  }, [expanded, scrollContainerRef]);

  const onToggle = () => {
    prevTopRef.current = cardRef.current?.getBoundingClientRect().top ?? null;
    toggleExpanded(id);
  };

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      ref={cardRef}
      className="w-full rounded-xl border border-cd-line bg-cd-surface-2 px-4 py-3 text-cd-text"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-cd-line/70 pb-1.5 font-mono text-3xs text-cd-muted">
        <span>
          Pasted note · {countCodePoints(content).toLocaleString()} chars
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line px-2 py-0.5 text-cd-text hover:border-cd-text"
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3" aria-hidden="true" />
                <span>Collapse</span>
              </>
            ) : (
              <>
                <ChevronDown className="size-3" aria-hidden="true" />
                <span>Expand</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void onCopy()}
            className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line px-2 py-0.5 text-cd-text hover:border-cd-text"
          >
            {copied ? (
              <Check className="size-3 text-cd-ok" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>
      <p
        className={cn(
          "text-sm/relaxed wrap-anywhere whitespace-pre-wrap text-cd-text-soft select-text",
          !expanded && "line-clamp-6",
        )}
      >
        {content}
      </p>
    </div>
  );
}

const MessageRow = memo(function MessageRow({
  msg,
  isLatest,
  prevUserPrompt,
  assistantName,
  isLoading,
  runEvents,
  scrollContainerRef,
  onSendPrompt,
  onRetry,
  onEdit,
  onSpeak,
  onSaveObsidian,
  onStateUpdated,
  onOpenMemory,
}: {
  msg: Message;
  isLatest: boolean;
  prevUserPrompt?: string;
  assistantName: string;
  isLoading: boolean;
  runEvents: ChatWorkspace["liveEvents"];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onSendPrompt: (prompt: string) => void;
  onRetry: (msg: Message) => void;
  onEdit: (msg: Message) => void;
  onSpeak: (text: string) => void;
  onSaveObsidian: (target: {
    messageId: string;
    content: string;
    promptHint?: string;
  }) => void;
  onStateUpdated: () => void;
  onOpenMemory: () => void;
}) {
  const spatial = useIsSpatial();
  // Only the authenticated message's actual job records can back a local table.
  const jobs = msg.metadata?.jobListings ?? [];
  const blockData: Record<string, AdaptiveData> = {
    "message:jobs": {
      type: "table",
      columns: ["Role", "Company", "Location", "Status"],
      rows: jobs
        .slice(0, 200)
        .map((job) => [
          String(job.role).slice(0, 500),
          String(job.company).slice(0, 500),
          job.location?.slice(0, 500) ?? null,
          String(job.status).slice(0, 500),
        ]),
    },
  };
  const blocks = Array.isArray(msg.metadata?.blocks)
    ? msg.metadata.blocks
    : spatial && jobs.length > 3
      ? [{ type: "table", title: "Job matches", dataRef: "message:jobs" }]
      : [];
  const [copiedMsg, setCopiedMsg] = useState(false);
  const isUser = msg.role === "user";
  const longPaste = isUser && isLongPaste(msg.content);
  const isFailed = msg.deliveryState === "failed";
  const receipt = msg.memoryReceipt ?? msg.metadata?.memoryReceipt;
  const agents = msg.metadata?.agents ?? [];
  const regions = msg.metadata?.regions ?? [];
  const model = msg.metadata?.model;

  const copyContent = async () => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedMsg(true);
      window.setTimeout(() => setCopiedMsg(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <article
      style={{ contentVisibility: "auto", containIntrinsicSize: "0 120px" }}
      className={cn(
        "flex flex-col gap-1.5",
        isUser ? "items-end" : "items-start",
      )}
    >
      <div
        className={cn(
          "min-w-0",
          isUser ? (longPaste ? "w-full" : "max-w-[85%]") : "w-full",
        )}
      >
        {isUser ? (
          longPaste ? (
            <LongPasteCard
              id={msg.id}
              content={msg.content}
              scrollContainerRef={scrollContainerRef}
            />
          ) : (
            <div className="rounded-2xl rounded-tr-sm border border-cd-line-strong bg-cd-surface-2 px-4 py-2.5 text-subhead/relaxed wrap-anywhere whitespace-pre-wrap text-cd-text">
              {msg.content}
            </div>
          )
        ) : (
          <div className="space-y-3 py-1 text-cd-text">
            <JarvisMarkdown content={msg.content} />
            {spatial && blocks.length ? (
              <AdaptiveBlockRenderer
                blocks={blocks}
                resolver={{
                  data: blockData,
                  artifactId: msg.metadata?.researchArtifactId,
                  proposalIds: (msg.metadata?.proposals ?? [])
                    .filter((p) => p.status === "pending")
                    .map((p) => p.proposalId),
                }}
              />
            ) : null}
            <RequestActions
              text={msg.content}
              busy={isLoading}
              latest={isLatest}
              send={onSendPrompt}
            />
            {msg.metadata?.clarificationOptions &&
            msg.metadata.clarificationOptions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {msg.metadata.clarificationOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isLoading}
                    onClick={() => onSendPrompt(opt)}
                    className="rounded-full border border-cd-line-strong bg-cd-surface px-3 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            ) : null}
            {msg.metadata?.researchArtifactId ? (
              <Link
                className="inline-flex items-center gap-1 font-mono text-2xs text-cd-text underline underline-offset-2"
                href={`/artifacts?id=${encodeURIComponent(msg.metadata.researchArtifactId)}`}
              >
                Open saved research
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </Link>
            ) : null}
            {msg.metadata ? (
              <TurnActionCards
                proposals={msg.metadata.proposals}
                browserChoice={msg.metadata.browserChoice}
                browserLaunched={msg.metadata.browserLaunched}
                notesSaved={msg.metadata.notesSaved}
                skillSuggestion={msg.metadata.skillSuggestion}
                jobListings={msg.metadata.jobListings}
                mediaAction={msg.metadata.mediaAction}
                onPrompt={onSendPrompt}
                onStateUpdated={onStateUpdated}
              />
            ) : null}
          </div>
        )}

        {isFailed ? (
          <div
            role="alert"
            className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cd-bad/50 bg-cd-bad/10 px-3 py-2 text-2xs text-cd-bad"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{msg.errorMessage ?? "Failed to send."}</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onEdit(msg)}
                className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line bg-cd-bg px-2 py-0.5 font-mono text-3xs text-cd-text hover:border-cd-text"
              >
                <Pencil className="size-2.5" aria-hidden="true" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => onRetry(msg)}
                className="inline-flex min-h-7 items-center gap-1 rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink"
              >
                <RotateCcw className="size-2.5" aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                onClick={() => void copyContent()}
                className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line bg-cd-bg px-2 py-0.5 font-mono text-3xs text-cd-text hover:border-cd-text"
              >
                <Copy className="size-2.5" aria-hidden="true" />
                {copiedMsg ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
        <span>{isUser ? "You" : assistantName}</span>
        <span>·</span>
        <span>{formatIstTime(msg.createdAt)}</span>
        {msg.deliveryState === "sending" ? (
          <span className="text-cd-muted">· Sending…</span>
        ) : null}
        {!isUser ? (
          <>
            <MemoryReceiptBadge receipt={receipt} onOpenMemory={onOpenMemory} />
            <button
              type="button"
              onClick={() => void copyContent()}
              title="Copy reply"
              aria-label="Copy reply"
              className="inline-flex min-h-6 items-center gap-1 rounded-sm px-1.5 py-0.5 text-cd-muted hover:text-cd-text"
            >
              {copiedMsg ? (
                <Check className="size-2.5 text-cd-ok" aria-hidden="true" />
              ) : (
                <Copy className="size-2.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onSpeak(msg.content)}
              title="Read aloud"
              aria-label="Read reply aloud"
              className="inline-flex min-h-6 items-center gap-1 rounded-sm px-1.5 py-0.5 text-cd-muted hover:text-cd-text"
            >
              <Volume2 className="size-2.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() =>
                onSaveObsidian({
                  messageId: msg.id,
                  content: msg.content,
                  promptHint: prevUserPrompt,
                })
              }
              title="Save to Obsidian"
              className="inline-flex min-h-6 items-center gap-1 rounded-sm px-1.5 py-0.5 text-cd-muted hover:text-cd-text"
            >
              <BookOpen className="size-2.5" aria-hidden="true" />
              <span>Save</span>
            </button>
            {msg.metadata?.runId || model || agents.length > 0 ? (
              <details className="group/diag">
                <summary className="cursor-pointer list-none rounded-sm px-1.5 py-0.5 text-cd-faint hover:text-cd-text">
                  Diagnostics
                </summary>
                <div className="mt-1.5 space-y-1.5 rounded-lg border border-cd-line bg-cd-surface p-2 text-3xs text-cd-muted">
                  <div className="flex flex-wrap gap-1.5">
                    {model ? <span>model: {model}</span> : null}
                    {agents.length > 0 ? (
                      <span>agents: {agents.join(", ")}</span>
                    ) : null}
                    {regions.length > 0 ? (
                      <span>regions: {regions.join(" -> ")}</span>
                    ) : null}
                    {typeof msg.metadata?.streamed === "boolean" ? (
                      <span>
                        streamed: {msg.metadata.streamed ? "live" : "atomic"}
                      </span>
                    ) : null}
                  </div>
                  {msg.metadata?.runId ? (
                    <ExecutionTracePanel events={runEvents} />
                  ) : null}
                </div>
              </details>
            ) : null}
          </>
        ) : null}
      </div>
    </article>
  );
});

export default function TranscriptPanel({
  messages,
  assistantName,
  sendPrompt,
  retryFailedMessage,
  editFailedMessage,
  visibleMessages,
  isLoading,
  liveEvents,
  loadMessages,
  activeSessionId,
  voice,
  setSaveDialogTarget,
  streamingReplies,
  activeRuns,
  sseConnected,
  swarmVersion,
  turnEventOffset,
  messagesEndRef,
  scrollContainerRef,
  jumpToLatest,
}: ChatWorkspace) {
  const visibleCount = useChatUiStore((s) => s.visibleCount);
  const showEarlierMessages = useChatUiStore((s) => s.showEarlierMessages);
  const pinnedToBottom = useChatUiStore((s) => s.pinnedToBottom);
  const setPinnedToBottom = useChatUiStore((s) => s.setPinnedToBottom);
  const setContextDrawerTab = useChatUiStore((s) => s.setContextDrawerTab);

  const { visible, hiddenCount } = windowMessages(
    visibleMessages,
    visibleCount,
  );

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedToBottom(distance < 96);
  }, [scrollContainerRef, setPinnedToBottom]);

  const handleSend = useCallback(
    (prompt: string) => void sendPrompt(prompt),
    [sendPrompt],
  );
  const handleSpeak = useCallback(
    (text: string) => void voice.speakText(text),
    [voice],
  );
  const handleStateUpdated = useCallback(
    () => void loadMessages(activeSessionId),
    [activeSessionId, loadMessages],
  );
  const handleOpenMemory = useCallback(
    () => setContextDrawerTab("memory"),
    [setContextDrawerTab],
  );

  const activeRunForSession =
    activeRuns.find((r) => r.sessionId === activeSessionId) ??
    (!activeSessionId ? activeRuns[0] : undefined);
  const liveText = activeRunForSession
    ? (activeSessionId
        ? streamingReplies[`${activeSessionId}::${activeRunForSession.id}`]
        : undefined) || streamingReplies[activeRunForSession.id]
    : activeSessionId
      ? streamingReplies[activeSessionId]
      : undefined;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-1 pb-6"
      >
        <div className="mx-auto w-full max-w-[72ch] space-y-6 py-4">
          {messages.length === 0 ? (
            <div className="py-10">
              <EmptyState
                icon={<MessageSquare className="size-4" aria-hidden="true" />}
                title={`Welcome to ${assistantName}`}
                description="Share context across multiple messages, paste long notes safely, or run background research while we talk. Saved facts appear with receipts in Memory."
              />
              <div className="mt-5 grid gap-2 sm:grid-cols-2">
                {CHAT_SUGGESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSend(q)}
                    className="rounded-xl border border-cd-line bg-cd-surface/80 px-3.5 py-2.5 text-left text-xs/relaxed text-cd-text transition-colors hover:border-cd-text"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {hiddenCount > 0 ? (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => showEarlierMessages(100)}
                    className="rounded-full border border-cd-line bg-cd-surface px-3.5 py-1.5 font-mono text-3xs text-cd-muted uppercase hover:border-cd-text hover:text-cd-text"
                  >
                    Load earlier messages ({hiddenCount} hidden)
                  </button>
                </div>
              ) : null}
              <SwarmPanel sessionId={activeSessionId} version={swarmVersion} />
              {visible.map((msg, idx) => {
                const prevUserPrompt =
                  idx > 0 && visible[idx - 1]?.role === "user"
                    ? visible[idx - 1]?.content
                    : undefined;
                const runEvents = msg.metadata?.runId
                  ? liveEvents.filter((e) => e.runId === msg.metadata?.runId)
                  : [];
                return (
                  <MessageRow
                    key={msg.id}
                    msg={msg}
                    isLatest={idx === visible.length - 1}
                    prevUserPrompt={prevUserPrompt}
                    assistantName={assistantName}
                    isLoading={isLoading}
                    runEvents={runEvents}
                    scrollContainerRef={scrollContainerRef}
                    onSendPrompt={handleSend}
                    onRetry={retryFailedMessage}
                    onEdit={editFailedMessage}
                    onSpeak={handleSpeak}
                    onSaveObsidian={setSaveDialogTarget}
                    onStateUpdated={handleStateUpdated}
                    onOpenMemory={handleOpenMemory}
                  />
                );
              })}
            </>
          )}

          {isLoading || voice.voiceState === "thinking" ? (
            <div className="space-y-2 py-1">
              {liveText ? (
                <div className="text-cd-text">
                  <JarvisMarkdown content={liveText} />
                </div>
              ) : null}
              <ExecutionTracePanel
                isLive
                connected={sseConnected}
                events={
                  activeRunForSession?.id
                    ? liveEvents.filter(
                        (e) => e.runId === activeRunForSession.id,
                      )
                    : liveEvents.slice(turnEventOffset)
                }
              />
            </div>
          ) : null}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {!pinnedToBottom && messages.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-cd-line-strong bg-cd-surface/95 px-3.5 py-1.5 font-mono text-3xs text-cd-text shadow-lg backdrop-blur-md hover:border-cd-text"
          >
            <ArrowDown className="size-3" aria-hidden="true" />
            <span>Jump to latest</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
