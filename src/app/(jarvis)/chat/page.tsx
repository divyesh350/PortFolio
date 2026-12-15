/**
 * @file page.tsx
 * @description JARVIS Chat Interface.
 */

"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";

interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
}

export default function JarvisChatPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [assistantName, setAssistantName] = useState("JARVIS");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const fetchMessages = useCallback(async () => {
    try {
      const res = await fetch("/api/jarvis/messages?limit=100");
      if (res.ok) {
        const data = await res.json();
        setMessages(data);
      }
    } catch (error) {
      console.error("Failed to fetch messages:", error);
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/jarvis/settings");
      if (res.ok) {
        const data = await res.json();
        setAssistantName(data.assistantName || "JARVIS");
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchMessages();
      await fetchSettings();
    })();
  }, [fetchMessages, fetchSettings]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMessage = input.trim();
    setInput("");
    setIsLoading(true);

    // Add user message immediately
    const tempId = `temp-${Date.now()}`;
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
        body: JSON.stringify({ prompt: userMessage, saveMessages: true }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          messageId?: string;
          reply: string;
        };
        setMessages((prev) => [
          ...prev,
          {
            id: data.messageId ?? `assistant-${Date.now()}`,
            role: "assistant",
            content: data.reply,
            createdAt: new Date().toISOString(),
          },
        ]);
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        alert("Failed to send message");
      }
    } catch {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      alert("An error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-cd-bg text-cd-text">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-cd-line bg-cd-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/today"
            className="font-mono text-sm font-semibold tracking-[0.16em] text-cd-text uppercase no-underline"
          >
            {assistantName}
          </Link>
          <JarvisHudNav />
        </div>
      </header>

      {/* Chat Area */}
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 py-6">
        <div
          className="flex-1 space-y-4 overflow-y-auto pb-4"
          ref={messagesEndRef}
        >
          {messages.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center text-gray-500">
              <svg
                className="mb-4 size-16 text-gray-700"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
                />
              </svg>
              <h3 className="text-lg font-medium text-gray-300">
                Welcome to {assistantName}
              </h3>
              <p className="mt-1 text-sm">
                Start a conversation by typing a message below.
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[75%] ${msg.role === "user" ? "order-2" : "order-1"}`}
                >
                  <div
                    className={`rounded-2xl border px-4 py-2.5 ${msg.role === "user" ? "rounded-tr-sm border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink" : "rounded-tl-sm border-cd-line bg-cd-surface text-cd-text"}`}
                  >
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                  <div className="mt-1 flex items-center gap-1 font-mono text-3xs text-cd-muted">
                    <span>{msg.role === "user" ? "You" : assistantName}</span>
                    <span>•</span>
                    <span>
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Input Area */}
        <div className="border-t border-cd-line bg-cd-surface/70 p-4 backdrop-blur-md">
          <form onSubmit={handleSubmit} className="flex gap-3">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`Message ${assistantName}...`}
              disabled={isLoading}
              rows={1}
              className="max-h-32 flex-1 resize-none rounded-xl border border-cd-line bg-cd-bg px-4 py-3 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="rounded-xl bg-cd-btn-bg px-6 py-3 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Sending..." : "Send"}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
