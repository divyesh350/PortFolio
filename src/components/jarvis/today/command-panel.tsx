import { AgentModelBar } from "@/components/jarvis/agent-model-bar";
import { RequestActions } from "@/components/jarvis/request-actions";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { SaveToObsidianDialog } from "@/components/jarvis/shared/save-to-obsidian-dialog";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";
import { cn } from "@/lib/cn";
import { Mic, MicOff, Send, Square, X } from "lucide-react";
import Link from "next/link";
import { QUICK_PROMPTS } from "./today-model";
import type { TodayWorkspace } from "./use-today-workspace";
export default function CommandPanel({
  voice,
  liveChat,
  events,
  toggleVoice,
  streamingReplies,
  turning,
  lastReply,
  setSaveDialogOpen,
  setLastReply,
  handleTurn,
  decidedProposals,
  skillSuggestions,
  fetchToday,
  saveDialogOpen,
  agentId,
  setAgentId,
  modelValue,
  setModelValue,
  promptInput,
  setPromptInput,
  stopExecution,
}: TodayWorkspace) {
  return (
    <>
      <div className="jv-hud-composer ja-dock pointer-events-none absolute inset-x-3 bottom-4 z-20 flex flex-col items-center gap-2 lg:right-84 lg:left-71">
        {voice.voiceState !== "idle" || voice.error ? (
          <div className="pointer-events-auto w-full max-w-150">
            <VoiceStagePanel
              compact
              voiceState={voice.voiceState}
              bars={voice.bars}
              interimTranscript={voice.interimTranscript}
              lastTranscript={voice.lastTranscript}
              error={voice.error}
              speakEnabled={voice.speakEnabled}
              liveMode={voice.liveMode}
              pausePhase={voice.pausePhase}
              voiceEngineLabel={voice.voiceEngineLabel}
              liveActionLabel={(() => {
                const run = liveChat;
                const latest =
                  run &&
                  events
                    .slice()
                    .reverse()
                    .find((event) => event.runId === run.id);
                if (!latest) return null;
                return latest.eventType === "tool_start" && latest.toolName
                  ? `Running ${latest.toolName}`
                  : latest.summary || null;
              })()}
              autoSendCapMs={voice.autoSendCapMs}
              captionStatus={voice.captionStatus}
              usingServerTranscription={voice.usingServerTranscription}
              lastEndpointReason={voice.lastEndpointReason}
              onToggleSpeak={() => voice.setSpeakEnabled((s) => !s)}
              onToggleLiveMode={() => voice.setLiveMode((m) => !m)}
              onToggleListening={toggleVoice}
              onSendNow={voice.stopListeningAndSend}
              onStopPlayback={voice.stopPlayback}
              onStopAll={voice.stopLocal}
              canRetryAudio={voice.canRetryAudio}
              onRetryAudio={voice.retryLastAudio}
              onEditTranscript={voice.editAndResendTranscript}
            />
          </div>
        ) : null}

        {(() => {
          const liveText = liveChat?.id
            ? streamingReplies[liveChat.id]
            : undefined;
          if (!liveText || (!turning && voice.voiceState !== "thinking")) {
            return null;
          }
          return (
            <div className="pointer-events-auto w-full max-w-150 rounded-xl border border-cd-line bg-cd-surface/90 p-3 text-xs text-cd-text backdrop-blur-md">
              <JarvisMarkdown content={liveText} compact />
            </div>
          );
        })()}

        {lastReply ? (
          <div className="pointer-events-auto w-full max-w-150 rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                {lastReply.model}
                {lastReply.agents?.length
                  ? ` · ${lastReply.agents.join("+")}`
                  : ""}{" "}
                · {lastReply.regions.join(" → ")}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSaveDialogOpen(true)}
                  className="font-mono text-3xs text-cd-muted underline-offset-2 hover:text-cd-text hover:underline"
                >
                  Save to Obsidian
                </button>
                <Link
                  href="/chat"
                  className="font-mono text-3xs text-cd-text no-underline underline-offset-2 hover:underline"
                >
                  Open Chat
                </Link>
                <button
                  type="button"
                  onClick={() => setLastReply(null)}
                  className="text-cd-muted hover:text-cd-text"
                  aria-label="Dismiss reply"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
            <div className="max-h-56 overflow-y-auto text-cd-text">
              <JarvisMarkdown content={lastReply.reply} compact />
              <RequestActions
                key={lastReply.reply}
                text={lastReply.reply}
                busy={turning}
                latest
                send={handleTurn}
              />
            </div>
            {lastReply.clarificationOptions &&
            lastReply.clarificationOptions.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {lastReply.clarificationOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={turning}
                    onClick={() => void handleTurn(opt)}
                    className="rounded-full border border-cd-line-strong bg-cd-bg/80 px-2.5 py-1 text-left font-mono text-3xs text-cd-text transition-colors hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            ) : null}
            <TurnActionCards
              proposals={lastReply.proposals}
              resolvedStatuses={decidedProposals}
              browserChoice={lastReply.browserChoice}
              browserLaunched={lastReply.browserLaunched}
              notesSaved={lastReply.notesSaved}
              skillSuggestion={
                lastReply.skillSuggestion ??
                (lastReply.runId ? skillSuggestions[lastReply.runId] : null)
              }
              jobListings={lastReply.jobListings}
              mediaAction={lastReply.mediaAction}
              onPrompt={(prompt) => void handleTurn(prompt)}
              onStateUpdated={() => void fetchToday(false)}
            />
            <SaveToObsidianDialog
              open={saveDialogOpen}
              content={lastReply.reply}
              onClose={() => setSaveDialogOpen(false)}
              onSaved={(saved) => {
                setLastReply((prev) =>
                  prev
                    ? {
                        ...prev,
                        notesSaved: [
                          ...(prev.notesSaved ?? []),
                          {
                            relativePath: saved.relativePath,
                            projectLink: saved.projectTitle
                              ? { projectTitle: saved.projectTitle }
                              : null,
                          },
                        ],
                      }
                    : prev,
                );
                void fetchToday(false);
              }}
            />
          </div>
        ) : null}

        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
          <AgentModelBar
            compact
            agentId={agentId}
            onAgentChange={setAgentId}
            modelValue={modelValue}
            onModelChange={setModelValue}
          />
        </div>

        <div className="pointer-events-auto flex max-w-full flex-wrap justify-center gap-1.5 max-sm:flex-nowrap max-sm:justify-start max-sm:overflow-x-auto max-sm:px-1">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handleTurn(q)}
              className="shrink-0 rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md transition-colors hover:border-cd-text"
            >
              {q.length > 28 ? `${q.slice(0, 26)}…` : q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleTurn(promptInput);
          }}
          className="pointer-events-auto flex w-full max-w-150 gap-2"
        >
          <button
            type="button"
            onClick={toggleVoice}
            title="Click Orb or Mic to speak with JARVIS"
            aria-label="Speak with JARVIS"
            className={cn(
              "inline-flex shrink-0 items-center justify-center rounded-xl border px-3 py-2.5 backdrop-blur-md transition-colors",
              voice.voiceState === "listening"
                ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                : "border-cd-line bg-cd-surface/85 text-cd-text hover:border-cd-text",
            )}
          >
            {voice.voiceState === "listening" ? (
              <MicOff className="size-3.5" aria-hidden="true" />
            ) : (
              <Mic className="size-3.5" aria-hidden="true" />
            )}
          </button>
          <input
            type="text"
            aria-label="Ask JARVIS"
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            placeholder="Click the Orb to speak, or ask JARVIS…"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-surface/85 px-3.5 py-2.5 font-mono text-xs text-cd-text backdrop-blur-md outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          {turning || voice.voiceState === "thinking" ? (
            <button
              type="button"
              onClick={stopExecution}
              title="Stop this conversation turn (Esc)"
              className="inline-flex items-center gap-1.5 rounded-xl border border-cd-text bg-cd-surface px-4 py-2.5 text-xs font-semibold text-cd-text transition-colors hover:bg-cd-btn-bg hover:text-cd-btn-ink"
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!promptInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:opacity-50"
            >
              <Send className="size-3.5" aria-hidden="true" />
              <span>Think</span>
            </button>
          )}
        </form>
      </div>
    </>
  );
}
