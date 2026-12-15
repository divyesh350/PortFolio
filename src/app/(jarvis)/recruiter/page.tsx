/**
 * @file page.tsx
 * @description JARVIS Recruiter AI — monochrome Command Deck simulator paired
 *              with live public portfolio grounding data.
 */

"use client";

import { useState, useRef, useEffect } from "react";
import { Loader2, Send, ShieldCheck } from "lucide-react";
import { JarvisPageShell } from "@/components/jarvis/jarvis-hud-nav";
import { BrowserLiveCallPanel } from "@/components/jarvis/voice/browser-live-call-panel";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";

interface Message {
  role: "user" | "assistant";
  content: string;
  sources?: string[];
}

interface RecruiterProfile {
  resume: Record<string, unknown> | null;
  projects: Array<{ title: string; summary: string; techStack: string[] }>;
  experiences: Array<{ role: string; company: string; period: string }>;
  skills: Array<{ title: string; items: string[] }>;
}

const SUGGESTED_QUESTIONS = [
  "What are Divyesh's key skills?",
  "Tell me about Divyesh's work experience",
  "What projects has Divyesh built?",
  "How can I contact Divyesh?",
] as const;

export default function RecruiterPage() {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "Hello! Ask anything about Divyesh's published portfolio, experience, skills, or active resume.",
      sources: ["portfolio", "resume"],
    },
  ]);
  const [profile, setProfile] = useState<RecruiterProfile | null>(null);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/recruiter/profile", { cache: "no-store" })
      .then((res) =>
        res.ok ? (res.json() as Promise<RecruiterProfile>) : null,
      )
      .then((data) => {
        if (active && data) setProfile(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const askQuestion = async (raw: string) => {
    const question = raw.trim();
    if (!question || isLoading) return;

    setInput("");
    setIsLoading(true);
    setMessages((prev) => [...prev, { role: "user", content: question }]);

    try {
      const res = await fetch("/api/recruiter/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          answer: string;
          sources?: string[];
        };
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: data.answer, sources: data.sources },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: "Error generating recruiter response.",
          },
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Network error reaching Recruiter AI." },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <JarvisPageShell className="flex flex-col">
      <PageHeader
        eyebrow="JARVIS · Public Firewall"
        title="Recruiter AI"
        description="Test how the public Recruiter assistant answers questions using only published CMS and public-safe resume data."
        actions={
          <Badge dot tone="ok">
            isPublic firewall active
          </Badge>
        }
      />

      <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Grounding Snapshot */}
        <aside className="space-y-4 lg:col-span-4">
          <BrowserLiveCallPanel
            username="divyesh"
            title="Recruiter Browser Call"
          />
          <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <ShieldCheck className="size-3.5" aria-hidden="true" />
              <span>Public Grounding Context</span>
            </div>
            {!profile ? (
              <p className="font-mono text-xs text-cd-faint">
                Loading public profile…
              </p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-cd-line pb-2">
                  <span className="text-cd-muted">Active Resume</span>
                  <Badge tone={profile.resume ? "ok" : "default"}>
                    {profile.resume ? "Indexed" : "None"}
                  </Badge>
                </div>
                <div>
                  <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                    Published Projects ({profile.projects.length})
                  </div>
                  <ul className="space-y-1 text-cd-text-soft">
                    {profile.projects.slice(0, 4).map((p) => (
                      <li key={p.title} className="truncate">
                        · {p.title}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                    Experience ({profile.experiences.length})
                  </div>
                  <ul className="space-y-1 text-cd-text-soft">
                    {profile.experiences.slice(0, 4).map((e) => (
                      <li key={`${e.role}-${e.company}`} className="truncate">
                        · {e.role} @ {e.company}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                    Skill Groups ({profile.skills.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {profile.skills.map((s) => (
                      <Badge key={s.title}>{s.title}</Badge>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        </aside>

        {/* Chat Area */}
        <section className="flex min-h-[500px] flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-8">
          <div className="flex-1 space-y-4 overflow-y-auto pb-4">
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div className="max-w-[82%] space-y-1">
                  <div
                    className={`rounded-2xl border px-4 py-2.5 text-sm ${
                      msg.role === "user"
                        ? "rounded-tr-sm border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                        : "rounded-tl-sm border-cd-line bg-cd-bg/80 text-cd-text"
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 font-mono text-3xs text-cd-muted ${
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    <span>{msg.role === "user" ? "You" : "Recruiter AI"}</span>
                    {msg.sources?.length ? (
                      <span>· sources: {msg.sources.join(", ")}</span>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>

          {messages.length === 1 ? (
            <div className="mb-3 flex flex-wrap gap-1.5 border-t border-cd-line pt-3">
              {SUGGESTED_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void askQuestion(q)}
                  className="rounded-full border border-cd-line bg-cd-bg px-3 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text"
                >
                  {q}
                </button>
              ))}
            </div>
          ) : null}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void askQuestion(input);
            }}
            className="flex gap-2 border-t border-cd-line pt-3"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about Divyesh's skills, projects, or experience…"
              disabled={isLoading}
              className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-bg px-3.5 py-2.5 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink hover:bg-cd-btn-bg-hover disabled:opacity-50"
            >
              {isLoading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-3.5" aria-hidden="true" />
              )}
              <span>Ask</span>
            </button>
          </form>
        </section>
      </div>
    </JarvisPageShell>
  );
}
