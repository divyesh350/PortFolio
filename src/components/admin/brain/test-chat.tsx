/**
 * @file test-chat.tsx
 * @description Real-time test chat sandbox for JARVIS co-pilot on /admin/brain.
 *              Dispatches queries through the reasoning LLM cascade with top-5 memory injection,
 *              displays last 10 messages, and highlights inline fact extraction results.
 *
 * @responsibilities
 * - Render last 10 conversation messages with role indicators and timestamps.
 * - Call sendTestChatMessageAction on the reasoning tier.
 * - Display provider telemetry (model, provider name, latency).
 * - Render inline notifications when new durable facts are extracted into memory.
 * - Allow clearing conversation history.
 *
 * @dependencies
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/textarea.tsx: Message textarea
 * - src/components/ui/badge.tsx: Metadata badges
 * - src/server/actions/jarvis.actions.ts: Chat server actions
 * - src/server/jarvis/chat-service.ts: Message contracts
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  clearTestChatAction,
  sendTestChatMessageAction,
} from "@/server/actions/jarvis.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";

interface TestChatProps {
  initialMessages: ChatMessageRecord[];
  onMemoriesUpdated?: (memories: KnowledgeMemoryItem[]) => void;
}

interface LastCallTelemetry {
  provider: string;
  model: string;
  latencyMs: number;
  extractedFacts: string[];
}

export function TestChat({
  initialMessages,
  onMemoriesUpdated,
}: TestChatProps) {
  const [messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [inputText, setInputText] = useState("");
  const [lastTelemetry, setLastTelemetry] = useState<LastCallTelemetry | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isSending, startSending] = useTransition();
  const [isClearing, startClearing] = useTransition();

  const chatContainerRef = useRef<HTMLDivElement>(null);

  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inputText.trim()) return;

    const messageToSend = inputText.trim();
    setInputText("");
    setErrorMessage(null);

    // Optimistically show user message
    const tempUserMsg: ChatMessageRecord = {
      id: `temp_${Date.now()}`,
      role: "user",
      content: messageToSend,
      createdAt: new Date(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    startSending(async () => {
      const res = await sendTestChatMessageAction({ message: messageToSend });

      if (!res.success || !res.result) {
        setErrorMessage(
          res.error ||
            "Chat request failed. Please check provider keys in your environment.",
        );
        // Roll back optimistic message if error
        setMessages((prev) => prev.filter((m) => m.id !== tempUserMsg.id));
        return;
      }

      setMessages(res.messages || []);
      setLastTelemetry({
        provider: res.result.provider,
        model: res.result.model,
        latencyMs: res.result.latencyMs,
        extractedFacts: res.result.extractedFacts,
      });

      if (res.memories && onMemoriesUpdated) {
        onMemoriesUpdated(res.memories);
      }
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleClear = () => {
    setErrorMessage(null);
    startClearing(async () => {
      const res = await clearTestChatAction();
      if (res.success) {
        setMessages([]);
        setLastTelemetry(null);
      } else {
        setErrorMessage(res.error || "Failed to clear chat history.");
      }
    });
  };

  return (
    <div className="space-y-4">
      {/* Telemetry & Notifications Bar */}
      {errorMessage && (
        <div className="rounded-lg border border-red/40 bg-red/10 px-4 py-3 text-sm text-red">
          {errorMessage}
        </div>
      )}

      {lastTelemetry && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-arc/40 bg-arc/5 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 font-mono">
            <span className="text-mute">Last Call:</span>
            <Badge className="border-arc/50 bg-arc/10 text-arc font-bold">
              {lastTelemetry.provider.toUpperCase()}
            </Badge>
            <span className="text-ink">{lastTelemetry.model}</span>
            <span className="text-mute">• {lastTelemetry.latencyMs}ms</span>
          </div>

          {lastTelemetry.extractedFacts.length > 0 && (
            <div className="flex items-center gap-2 text-arc font-medium">
              <span>
                ⚡ Extracted {lastTelemetry.extractedFacts.length} durable
                fact(s) to memory
              </span>
            </div>
          )}
        </div>
      )}

      {/* Chat Container */}
      <Card className="border-line p-0 overflow-hidden">
        {/* Chat Header */}
        <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3">
          <div className="flex items-center gap-2">
            <h3 className="font-display text-lg font-bold uppercase text-ink">
              JARVIS Live Brain Test
            </h3>
            <span className="text-xs text-mute font-mono">
              (Reasoning Tier • 10-turn window)
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClear}
            disabled={isClearing || messages.length === 0}
            className="text-xs text-mute hover:text-red"
          >
            {isClearing ? "Clearing..." : "Clear History"}
          </Button>
        </div>

        {/* Message Log */}
        <div
          ref={chatContainerRef}
          className="min-h-[360px] max-h-[500px] overflow-y-auto p-4 space-y-4 bg-bg/50"
        >
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-mute text-sm space-y-2">
              <span className="text-2xl">🤖</span>
              <p className="font-semibold text-ink">Brain Test Chat Ready</p>
              <p className="text-xs max-w-sm">
                Send a message to test reasoning tier responses, semantic memory
                retrieval, and automatic inline fact extraction.
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === "user" ? "items-end" : "items-start"
                }`}
              >
                <div className="flex items-center gap-2 mb-1 px-1">
                  <span
                    className={`text-[11px] font-mono font-bold uppercase ${
                      msg.role === "user" ? "text-gold" : "text-arc"
                    }`}
                  >
                    {msg.role === "user" ? "You (Divyesh)" : "JARVIS"}
                  </span>
                  <span className="text-[10px] text-mute font-mono">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>

                <div
                  className={`rounded-lg px-4 py-2.5 max-w-2xl text-sm leading-relaxed ${
                    msg.role === "user"
                      ? "bg-surface border border-line text-ink"
                      : "bg-surface/80 border border-arc/20 text-ink shadow-sm"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </div>
            ))
          )}

          {isSending && (
            <div className="flex items-center gap-2 text-xs text-mute font-mono py-2">
              <span className="inline-block animate-spin">⟳</span>
              <span>Thinking on reasoning tier & extracting facts...</span>
            </div>
          )}
        </div>

        {/* Input Bar */}
        <form
          onSubmit={handleSend}
          className="border-t border-line bg-surface p-3 flex gap-2 items-end"
        >
          <Textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a test query or state a personal fact (e.g. 'I paid 50,000 INR toward loan principal today'). Press Enter to send..."
            rows={2}
            className="text-xs resize-none"
            disabled={isSending}
          />
          <Button
            type="submit"
            disabled={isSending || !inputText.trim()}
            className="bg-gold text-bg font-bold hover:bg-gold/90 shrink-0 h-10 px-5"
          >
            {isSending ? "Dispatching..." : "Send"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
