import { ExecutionTracePanel } from "@/components/jarvis/chat/execution-trace-panel";
import { RequestActions } from "@/components/jarvis/request-actions";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstTime } from "@/lib/ist-format";
import {
  ArrowUpRight,
  BookOpen,
  MessageSquare,
  Sparkles,
  Volume2,
} from "lucide-react";
import Link from "next/link";
import { CHAT_SUGGESTIONS } from "./chat-model";
import type { ChatWorkspace } from "./use-chat-workspace";
export default function TranscriptPanel({
  messages,
  assistantName,
  sendPrompt,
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
  turnEventOffset,
  messagesEndRef,
}: ChatWorkspace) {
  return (
    <>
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
                        <ArrowUpRight className="size-3" aria-hidden="true" />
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
                      <>
                        <button
                          type="button"
                          onClick={() => void voice.speakText(msg.content)}
                          title="Read aloud"
                          aria-label="Read reply aloud"
                          className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted hover:border-cd-text hover:text-cd-text"
                        >
                          <Volume2 className="size-2.5" aria-hidden="true" />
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
                          <BookOpen className="size-2.5" aria-hidden="true" />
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
                    ? liveEvents.filter((e) => e.runId === activeRuns[0]?.id)
                    : liveEvents.slice(turnEventOffset)
                }
              />
            </div>
          </div>
        ) : null}
        <div ref={messagesEndRef} />
      </div>
    </>
  );
}
