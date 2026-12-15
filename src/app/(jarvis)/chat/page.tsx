/**
 * @file page.tsx
 * @description JARVIS Chat Interface.
 */

"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";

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
      const res = await fetch("/api/jarvis/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "user", content: userMessage }),
      });

      if (res.ok) {
        const data = await res.json();
        // Replace temp message with actual message
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? { ...m, id: data.id, createdAt: data.createdAt }
              : m,
          ),
        );

        // If assistant responds, we'd normally get it via streaming or polling
        // For now, simulate a response
        setTimeout(() => {
          const assistantMsg = {
            id: `assistant-${Date.now()}`,
            role: "assistant" as const,
            content:
              "I'm processing your request. This is a placeholder response from JARVIS.",
            createdAt: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, assistantMsg]);
        }, 500);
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
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                {assistantName}
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="font-medium text-blue-400">
                  Chat
                </Link>
                <Link href="/skills" className="text-gray-400 hover:text-white">
                  Skills
                </Link>
                <Link
                  href="/artifacts"
                  className="text-gray-400 hover:text-white"
                >
                  Artifacts
                </Link>
                <Link
                  href="/life-os"
                  className="text-gray-400 hover:text-white"
                >
                  Life OS
                </Link>
                <Link
                  href="/obsidian"
                  className="text-gray-400 hover:text-white"
                >
                  Obsidian
                </Link>
                <Link
                  href="/browser"
                  className="text-gray-400 hover:text-white"
                >
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link
                  href="/settings"
                  className="text-gray-400 hover:text-white"
                >
                  Settings
                </Link>
              </nav>
            </div>
            <form action="/api/auth/logout" method="POST">
              <button
                type="submit"
                className="text-sm text-gray-400 hover:text-white"
              >
                Sign out
              </button>
            </form>
          </div>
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
                    className={`rounded-2xl px-4 py-2.5 ${msg.role === "user" ? "rounded-tr-sm bg-blue-600 text-white" : "rounded-tl-sm bg-gray-800 text-gray-100"}`}
                  >
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-xs text-gray-500">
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
        <div className="border-t border-gray-800 bg-gray-900/50 p-4 backdrop-blur-sm">
          <form onSubmit={handleSubmit} className="flex gap-3">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`Message ${assistantName}...`}
              disabled={isLoading}
              rows={1}
              className="max-h-32 flex-1 resize-none rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-white placeholder-gray-500 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="rounded-xl bg-blue-600 px-6 py-3 font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Sending..." : "Send"}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
