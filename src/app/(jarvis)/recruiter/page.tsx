/**
 * @file page.tsx
 * @description JARVIS Recruiter AI.
 */

"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";

interface Message {
  role: "user" | "assistant";
  content: string;
}

export default function RecruiterPage() {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "Hello! I'm the Recruiter AI. Ask me anything about Divyesh's portfolio, experience, skills, or background.",
    },
  ]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMessage = input.trim();
    setInput("");
    setIsLoading(true);

    setMessages((prev) => [...prev, { role: "user", content: userMessage }]);

    try {
      const res = await fetch("/api/recruiter/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: userMessage }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: data.answer },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: "Sorry, I encountered an error. Please try again.",
          },
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "Sorry, I encountered an error. Please try again.",
        },
      ]);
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

  const suggestedQuestions = [
    "What are Divyesh's key skills?",
    "Tell me about Divyesh's work experience",
    "What projects has Divyesh built?",
    "What is Divyesh's current role?",
    "How can I contact Divyesh?",
  ];

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                JARVIS
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="text-gray-400 hover:text-white">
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
                <Link href="/recruiter" className="font-medium text-pink-400">
                  Recruiter AI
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
          {messages.map((msg, i) => (
            <div
              key={i}
              className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[75%] ${msg.role === "user" ? "order-2" : "order-1"}`}
              >
                <div
                  className={`rounded-2xl px-4 py-2.5 ${msg.role === "user" ? "rounded-tr-sm bg-pink-600 text-white" : "rounded-tl-sm bg-gray-800 text-gray-100"}`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
                <div className="mt-1 flex items-center gap-1 text-xs text-gray-500">
                  <span>{msg.role === "user" ? "You" : "Recruiter AI"}</span>
                </div>
              </div>
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {/* Suggested Questions */}
        {messages.length === 1 && (
          <div className="px-4 pb-4">
            <p className="mb-3 text-sm text-gray-500">Suggested questions:</p>
            <div className="flex flex-wrap gap-2">
              {suggestedQuestions.map((q, i) => (
                <button
                  key={i}
                  onClick={() => {
                    setInput(q);
                    handleSubmit({
                      preventDefault: () => {},
                    } as React.FormEvent);
                  }}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 transition-colors hover:bg-gray-700 hover:text-white"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Input Area */}
        <div className="border-t border-gray-800 bg-gray-900/50 p-4 backdrop-blur-sm">
          <form onSubmit={handleSubmit} className="flex gap-3">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about Divyesh's portfolio, skills, experience..."
              disabled={isLoading}
              rows={1}
              className="max-h-32 flex-1 resize-none rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-white placeholder-gray-500 focus:border-transparent focus:ring-2 focus:ring-pink-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="rounded-xl bg-pink-600 px-6 py-3 font-medium text-white transition-colors hover:bg-pink-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Thinking..." : "Ask"}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
