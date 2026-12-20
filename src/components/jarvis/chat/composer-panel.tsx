import { cn } from "@/lib/cn";
import { Mic, MicOff, Send, Square } from "lucide-react";
import type { ChatWorkspace } from "./use-chat-workspace";
export default function ComposerPanel({
  sendPrompt,
  input,
  setVoiceDrawerOpen,
  voice,
  setInput,
  assistantName,
  isLoading,
  stopExecution,
}: ChatWorkspace) {
  return (
    <>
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
          {voice.lastTranscript && !input && voice.voiceState === "idle" && (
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
              <Square className="size-3.5 fill-current" aria-hidden="true" />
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
    </>
  );
}
