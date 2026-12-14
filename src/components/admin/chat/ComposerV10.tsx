"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { Mic, Send } from "lucide-react";

interface ComposerV10Props {
  inputText: string;
  onInputChange: (text: string) => void;
  onSubmit: (text: string) => void;
  onVoiceClick: () => void;
  isStreaming: boolean;
  disabled?: boolean;
  placeholder?: string;
}

const QUICK_PROMPTS = [
  "/inbox-triage",
  "Today's plan",
  "Find jobs",
  "Log expense",
] as const;

export function ComposerV10({
  inputText,
  onInputChange,
  onSubmit,
  onVoiceClick,
  isStreaming,
  disabled = false,
  placeholder = "Ask JARVIS, log work, or approve a pending proposal…",
}: ComposerV10Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(120, Math.max(44, el.scrollHeight))}px`;
  }, [inputText]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const clean = inputText.trim();
        if (clean && !isStreaming) {
          onSubmit(clean);
        }
      }
    },
    [inputText, isStreaming, onSubmit],
  );

  return (
    <div
      className="mx-auto flex w-full max-w-[720px] flex-col gap-2 px-4"
      style={{ paddingBottom: "16px" }}
    >
      {/* Quick prompt chips */}
      <div className="flex flex-wrap gap-2" style={{ marginBottom: "8px" }}>
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => {
              onInputChange(prompt);
              onSubmit(prompt);
            }}
            disabled={disabled || isStreaming}
            className="cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors hover:border-current"
            style={{
              font: "10.5px ui-monospace, Menlo, monospace",
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              borderRadius: "99px",
              padding: "4px 10px",
              color: "var(--chat-mut)",
              background: "transparent",
              borderColor: "var(--chat-line)",
            }}
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Input box */}
      <div
        className="flex items-end gap-2"
        style={{
          border: `1px solid ${focused ? "var(--chat-fg)" : "var(--chat-line)"}`,
          borderRadius: "14px",
          padding: "8px 8px 8px 14px",
          background: "var(--chat-pan)",
        }}
      >
        <textarea
          ref={textareaRef}
          id="q"
          value={inputText}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          disabled={disabled || isStreaming}
          placeholder={placeholder}
          rows={1}
          style={{
            flex: 1,
            border: 0,
            outline: 0,
            background: "none",
            color: "var(--chat-fg)",
            font: "inherit",
            resize: "none",
            padding: "6px 0",
            maxHeight: "120px",
            minHeight: "28px",
            lineHeight: "1.5",
            width: "100%",
          }}
          aria-label="Message input"
        />
        <button
          type="button"
          onClick={onVoiceClick}
          disabled={disabled || isStreaming}
          className="shrink-0 p-1 text-current transition-opacity hover:opacity-70"
          style={{ fontSize: "18px", lineHeight: 1 }}
          aria-label={isStreaming ? "Listening..." : "Voice input"}
        >
          <Mic className="size-5" />
        </button>
        <button
          type="button"
          onClick={() => {
            const clean = inputText.trim();
            if (clean && !isStreaming) {
              onSubmit(clean);
            }
          }}
          disabled={disabled || isStreaming || !inputText.trim()}
          className="shrink-0 rounded-full px-4 py-1.5 text-xs font-medium transition-colors"
          style={{
            background: "var(--chat-fg)",
            color: "var(--chat-bg)",
            border: "1px solid var(--chat-fg)",
            borderRadius: "99px",
            padding: "6px 11px",
          }}
          aria-label="Send message"
        >
          <Send className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
