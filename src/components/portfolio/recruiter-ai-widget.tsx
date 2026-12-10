/**
 * @file recruiter-ai-widget.tsx
 * @description Public Recruiter AI Assistant dock & drawer for `/` homepage.
 *              Styled in Big Shoulders Display + Manrope obsidian editorial tokens,
 *              querying strictly public grounded facts via POST /api/public/ask (15 req/hr limit).
 *
 * @responsibilities
 * - Provide compact non-intrusive bottom-right toggle chip ("Ask Divyesh's AI").
 * - Offer 3 quick-start chips, 300-char live counter, accessible message feed, and Resume PDF link.
 * - Handle HTTP 429 rate-limit feedback cleanly with fallback email/resume links.
 *
 * @dependencies
 * - react: useState
 * - src/config/personal-info: PERSONAL_INFO
 *
 * @usedBy
 * - src/app/(portfolio)/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useState } from "react";
import { PERSONAL_INFO } from "@/config/personal-info";

interface PublicMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

const QUICK_CHIPS = [
  "What AI & Next.js systems has Divyesh shipped?",
  "Summarize Divyesh's backend & database architecture experience.",
  "What roles is Divyesh looking for and how can we contact him?",
] as const;

let publicMsgSeq = 0;
function nextPublicMessageId(prefix: "u" | "a"): string {
  publicMsgSeq += 1;
  return `${prefix}_${publicMsgSeq}`;
}

export function RecruiterAiWidget({
  hasResume = false,
  defaultOpen = false,
  showPoweredByBadge = false,
  tenantSlug,
}: {
  hasResume?: boolean;
  defaultOpen?: boolean;
  showPoweredByBadge?: boolean;
  tenantSlug?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<PublicMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hi — I am Divyesh's public portfolio AI. Ask me about his shipped systems, AI/Next.js architecture, or engineering background.",
    },
  ]);

  async function askQuestion(rawQ: string) {
    const clean = rawQ.trim();
    if (clean.length < 2 || loading) return;

    setError(null);
    setLoading(true);
    const userMsg: PublicMessage = {
      id: nextPublicMessageId("u"),
      role: "user",
      content: clean,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");

    try {
      const res = await fetch("/api/public/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: clean }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 429) setRemaining(0);
        throw new Error(
          json.error || "Unable to answer right now. Please email Divyesh.",
        );
      }

      if (typeof json.remaining === "number") {
        setRemaining(json.remaining);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: nextPublicMessageId("a"),
          role: "assistant",
          content: json.answer,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed right-4 bottom-4 z-40 sm:right-6 sm:bottom-6">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="group inline-flex min-h-11 items-center gap-2.5 border border-line bg-bg/90 px-4 py-2 font-sans text-xs font-semibold tracking-wide-brand text-ink uppercase shadow-xl backdrop-blur-md transition hover:border-red hover:text-red"
          aria-label="Open Recruiter AI Assistant"
        >
          <span className="size-2 rounded-full bg-gold transition group-hover:bg-red" />
          <span>Ask Recruiter AI</span>
        </button>
      ) : (
        <section
          aria-label="Recruiter AI Assistant"
          className="flex w-[calc(100vw-2rem)] max-w-md flex-col border border-line bg-bg/95 shadow-2xl backdrop-blur-md"
        >
          <header className="flex items-center justify-between border-b border-line px-4 py-3">
            <div>
              <h2 className="m-0 font-display text-lg font-black tracking-wider text-ink uppercase">
                Recruiter AI
              </h2>
              <p className="m-0 font-sans text-2xs text-mute">
                Grounded in public projects, experience &amp; resume
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="border border-line px-2.5 py-1 font-sans text-2xs tracking-wider text-mute uppercase transition hover:border-red hover:text-ink"
            >
              Close
            </button>
          </header>

          {/* Messages */}
          <div className="max-h-72 space-y-3 overflow-y-auto px-4 py-3 font-sans text-xs/relaxed">
            {messages.map((m) => (
              <div
                key={m.id}
                className={
                  m.role === "user"
                    ? "ml-6 border border-line bg-surface/60 px-3 py-2 text-ink"
                    : "mr-4 border-l-2 border-red pl-3 text-ink-soft"
                }
              >
                <p className="m-0 whitespace-pre-wrap">{m.content}</p>
              </div>
            ))}
            {loading && (
              <p className="m-0 text-2xs tracking-wider text-gold uppercase">
                Thinking...
              </p>
            )}
          </div>

          {/* Quick Prompt Chips */}
          <div className="flex flex-wrap gap-1.5 border-t border-line/70 px-4 py-2">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={loading}
                onClick={() => void askQuestion(chip)}
                className="border border-line bg-bg px-2 py-1 text-left font-sans text-3xs text-mute transition hover:border-gold hover:text-ink disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>

          {error && (
            <div className="border-t border-red/30 bg-red/10 px-4 py-2 font-sans text-2xs text-red">
              {error}
            </div>
          )}

          {/* Input Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void askQuestion(input);
            }}
            className="space-y-2 border-t border-line p-3"
          >
            <div className="flex gap-2">
              <input
                type="text"
                maxLength={300}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask about stack, projects, availability..."
                className="min-w-0 flex-1 border border-line bg-bg px-3 py-2 font-sans text-xs text-ink outline-hidden focus:border-red"
              />
              <button
                type="submit"
                disabled={loading || input.trim().length < 2}
                className="shrink-0 bg-red px-4 py-2 font-sans text-xs font-bold tracking-wider text-ink uppercase transition hover:opacity-90 disabled:opacity-40"
              >
                Ask
              </button>
            </div>
            <div className="flex items-center justify-between font-sans text-3xs text-mute">
              <span>
                {input.length}/300
                {remaining !== null ? ` · ${remaining} left/hr` : ""}
              </span>
              <div className="flex items-center gap-3">
                {hasResume && (
                  <a
                    href="/api/resume"
                    download="Divyesh-Bakaraniya-Resume.pdf"
                    className="text-gold no-underline hover:underline"
                  >
                    Resume PDF ↓
                  </a>
                )}
                <a
                  href={`mailto:${PERSONAL_INFO.contact.email}`}
                  className="text-ink-soft no-underline hover:text-ink"
                >
                  Email Divyesh
                </a>
              </div>
            </div>
            {showPoweredByBadge && (
              <div
                data-tenant-slug={tenantSlug ?? "default"}
                className="flex items-center justify-between border-t border-line pt-2 font-sans text-3xs text-mute"
              >
                <span>Grounded on public portfolio facts only</span>
                <a
                  href="/admin/login"
                  className="font-semibold tracking-wide text-ink-soft no-underline hover:text-ink"
                >
                  Powered by JARVIS OS ↗
                </a>
              </div>
            )}
          </form>
        </section>
      )}
    </div>
  );
}
