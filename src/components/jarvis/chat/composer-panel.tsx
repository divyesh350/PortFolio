"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileUp,
  Mic,
  MicOff,
  Send,
  Square,
} from "lucide-react";
import { cn } from "@/lib/cn";
import {
  LONG_PASTE_CHARS,
  MAX_TURN_CHARS,
  MAX_TURN_UTF8_BYTES,
  WARN_PASTE_CHARS,
  countCodePoints,
  utf8ByteLength,
} from "./chat-limits";
import { useChatUiStore } from "./chat-ui-store";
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
  listeningState,
  finishListening,
  cancelListening,
  answerPendingNow,
}: ChatWorkspace) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const openImportDialog = useChatUiStore((s) => s.openImportDialog);
  const [queueOpen, setQueueOpen] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);

  const codepoints = useMemo(() => countCodePoints(input), [input]);
  const utf8Bytes = useMemo(() => utf8ByteLength(input), [input]);
  const isOverLimit =
    codepoints > MAX_TURN_CHARS || utf8Bytes > MAX_TURN_UTF8_BYTES;
  const isLongDraft = codepoints >= LONG_PASTE_CHARS;
  const showCounter = codepoints >= 2_000 || isOverLimit;
  const listeningActive = Boolean(listeningState?.active);
  const pendingCount = listeningState?.pendingCount ?? 0;
  const pendingQuestions = listeningState?.pendingQuestions ?? [];

  // Auto-grow multiline composer cleanly up to a readable cap.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [input]);

  // Sync --vv-h and lift sticky composer/listening bar above the mobile soft keyboard.
  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const syncViewport = () => {
      document.documentElement.style.setProperty("--vv-h", `${vv.height}px`);
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboardInset(inset > 80 ? Math.round(inset) : 0);
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
      document.documentElement.style.removeProperty("--vv-h");
    };
  }, []);

  // Collapse queued-questions popover on Escape.
  useEffect(() => {
    if (!queueOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setQueueOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [queueOpen]);

  return (
    <div
      style={
        keyboardInset > 0
          ? { paddingBottom: `${keyboardInset + 10}px` }
          : undefined
      }
      className="jv-chat-composer sticky bottom-0 border-t border-cd-line bg-cd-bg/95 pt-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] backdrop-blur-md"
    >
      <div className="mx-auto w-full max-w-[72ch] space-y-2">
        {listeningActive ? (
          <div className="space-y-1.5">
            {queueOpen && pendingQuestions.length > 0 ? (
              <div className="rounded-lg border border-cd-line-strong bg-cd-surface p-2 text-xs">
                <div className="mb-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Queued ({pendingQuestions.length})
                </div>
                <ul className="space-y-1.5">
                  {pendingQuestions.map((q) => (
                    <li
                      key={q.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-cd-line bg-cd-bg px-2 py-1"
                    >
                      <span className="min-w-0 flex-1 truncate text-cd-text">
                        {q.text}
                      </span>
                      <button
                        type="button"
                        disabled={isLoading}
                        onClick={() => {
                          setQueueOpen(false);
                          answerPendingNow(q.text);
                        }}
                        className="min-h-7 shrink-0 rounded-sm border border-cd-line-strong px-2 font-mono text-3xs text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
                      >
                        Answer now
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Compact 34px §4.2a Listening bar: no repeated instructions */}
            <div className="flex min-h-8.5 w-full flex-nowrap items-center justify-between gap-2 rounded-lg border border-cd-line-strong bg-cd-surface-2 px-2.5 py-1">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-cd-text motion-safe:animate-pulse"
                />
                <span
                  role="status"
                  aria-live="polite"
                  className="truncate font-mono text-3xs text-cd-text"
                >
                  <span className="max-sm:hidden">
                    {pendingCount > 0
                      ? `Listening · ${pendingCount} pending`
                      : "Listening"}
                  </span>
                  <span className="sm:hidden">
                    {pendingCount > 0
                      ? `Listening (${pendingCount})`
                      : "Listening"}
                  </span>
                </span>
                {pendingQuestions.length > 0 ? (
                  <button
                    type="button"
                    aria-expanded={queueOpen}
                    aria-label="Toggle pending questions"
                    onClick={() => setQueueOpen((prev) => !prev)}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-cd-muted hover:text-cd-text"
                  >
                    {queueOpen ? (
                      <ChevronDown className="size-3" aria-hidden="true" />
                    ) : (
                      <ChevronUp className="size-3" aria-hidden="true" />
                    )}
                  </button>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    setQueueOpen(false);
                    finishListening();
                  }}
                  aria-label="Finish listening and answer pending questions"
                  className="inline-flex min-h-6.5 items-center rounded-md bg-cd-btn-bg px-2.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase transition-colors hover:bg-cd-btn-bg-hover disabled:opacity-50"
                >
                  Finish
                </button>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    setQueueOpen(false);
                    void cancelListening();
                  }}
                  aria-label="Cancel listening and clear pending questions"
                  className="inline-flex min-h-6.5 items-center rounded-md border border-cd-line-strong px-2 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {isLongDraft ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-surface-2 px-3 py-1.5 font-mono text-3xs text-cd-muted">
            <span>
              {isOverLimit
                ? `Exceeds ${MAX_TURN_CHARS.toLocaleString()}-char single-message cap (${codepoints.toLocaleString()} chars).`
                : codepoints >= WARN_PASTE_CHARS
                  ? `Large paste ready (${codepoints.toLocaleString()} chars). Send in one turn or split via Private Import.`
                  : `Long message (${codepoints.toLocaleString()} chars) · will display collapsed.`}
            </span>
            <button
              type="button"
              onClick={() => openImportDialog(input)}
              className="rounded-sm border border-cd-line-strong px-2 py-0.5 text-cd-text uppercase hover:border-cd-text"
            >
              Open in Private Import
            </button>
          </div>
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (isOverLimit) {
              openImportDialog(input);
              return;
            }
            void sendPrompt(input, { fromComposer: true });
          }}
          className="flex items-end gap-2"
        >
          <button
            type="button"
            onClick={() => openImportDialog(input)}
            title="Private Import (split large text safely)"
            aria-label="Private Import"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-cd-line bg-cd-surface text-cd-muted transition-colors hover:border-cd-text hover:text-cd-text"
          >
            <FileUp className="size-4" aria-hidden="true" />
          </button>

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
              "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border transition-colors",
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

          <div className="relative min-w-0 flex-1">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // Respect IME composition (Gujarati / Hindi / CJK input methods).
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (isOverLimit) {
                    openImportDialog(input);
                    return;
                  }
                  void sendPrompt(input, { fromComposer: true });
                }
              }}
              placeholder={`Message ${assistantName}…`}
              rows={1}
              className="block max-h-[220px] min-h-11 w-full resize-none rounded-xl border border-cd-line bg-cd-surface px-4 py-2.5 text-sm/relaxed text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
            />
            {showCounter ? (
              <span
                className={cn(
                  "pointer-events-none absolute right-2.5 bottom-1.5 font-mono text-3xs",
                  isOverLimit ? "text-cd-bad" : "text-cd-faint",
                )}
              >
                {codepoints.toLocaleString()}/{MAX_TURN_CHARS.toLocaleString()}
              </span>
            ) : null}
          </div>

          {isLoading ? (
            <button
              type="button"
              onClick={stopExecution}
              title="Stop AI execution (Esc)"
              aria-label="Stop AI execution"
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-cd-text bg-cd-surface px-4 text-xs font-semibold text-cd-text transition-colors hover:bg-cd-btn-bg hover:text-cd-btn-ink"
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
              <span className="max-sm:hidden">Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label={isOverLimit ? "Import" : "Send"}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="size-3.5" aria-hidden="true" />
              <span className="max-sm:hidden">
                {isOverLimit ? "Import" : "Send"}
              </span>
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
