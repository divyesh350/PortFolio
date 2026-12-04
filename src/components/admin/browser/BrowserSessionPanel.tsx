"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

interface BrowserSessionView {
  id: string;
  site: string;
  provider: string;
  status: string;
  stage: string | null;
  errorKind: string | null;
  sourceUrl: string | null;
  liveUrl: string | null;
  lastScreenshotKey: string | null;
  proofKey: string | null;
  fieldSummaryJson: {
    answers?: Record<string, string>;
    unknownQuestions?: string[];
  } | null;
}

export function BrowserSessionPanel() {
  const [sessions, setSessions] = useState<BrowserSessionView[]>([]);
  const [killSwitch, setKillSwitch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const [sessionRes, usageRes] = await Promise.all([
      fetch("/api/jarvis/browser/sessions?active=1"),
      fetch("/api/admin/browser/usage"),
    ]);
    if (sessionRes.ok) {
      const json = (await sessionRes.json()) as {
        sessions: BrowserSessionView[];
      };
      setSessions(json.sessions);
    }
    if (usageRes.ok) {
      const usage = (await usageRes.json()) as { killSwitch?: boolean };
      setKillSwitch(Boolean(usage.killSwitch));
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- admin session hydration
    void reload();
    const timer = window.setInterval(() => void reload(), 4000);
    return () => window.clearInterval(timer);
  }, []);

  async function command(id: string, action: string) {
    setError(null);
    const res = await fetch(`/api/jarvis/browser/sessions/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) setError(json?.error || "Command failed.");
    await reload();
  }

  async function toggleKill() {
    await fetch("/api/admin/browser/kill-switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !killSwitch }),
    });
    await reload();
  }

  return (
    <Card className="border-line p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
            Browser sessions
          </h2>
          <p className="text-[11px] font-mono text-mute">
            Status comes from the session record. A model reply cannot mark this
            complete.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant={killSwitch ? "primary" : "outline"}
          onClick={() => void toggleKill()}
        >
          {killSwitch ? "Kill switch on" : "Kill switch off"}
        </Button>
      </div>
      {error ? <p className="text-xs font-mono text-red">{error}</p> : null}
      {sessions.length === 0 ? (
        <p className="text-xs font-mono text-mute">No open browser session.</p>
      ) : (
        sessions.map((session) => {
          const summary = session.fieldSummaryJson;
          return (
            <article
              key={session.id}
              className="space-y-2 rounded-lg border border-line p-3"
            >
              <p className="text-xs font-mono text-ink">
                {session.site} · {session.provider} · {session.status}
                {session.stage ? ` · ${session.stage}` : ""}
                {session.errorKind ? ` · ${session.errorKind}` : ""}
              </p>
              {session.liveUrl ? (
                <iframe
                  title={`Browser session ${session.site}`}
                  src={session.liveUrl}
                  sandbox="allow-scripts allow-same-origin"
                  allow="clipboard-read; clipboard-write"
                  className="h-72 w-full rounded-md border border-line bg-bg"
                />
              ) : session.lastScreenshotKey || session.proofKey ? (
                <Image
                  alt={`${session.site} proof`}
                  src={`/api/jarvis/browser/sessions/${session.id}/screenshot`}
                  width={960}
                  height={540}
                  unoptimized
                  className="max-h-72 w-full rounded-md border border-line object-contain"
                />
              ) : (
                <p className="text-[11px] font-mono text-mute">
                  Waiting for a screenshot or live view.
                </p>
              )}
              {summary?.unknownQuestions &&
              summary.unknownQuestions.length > 0 ? (
                <p className="text-xs text-ink-soft">
                  Needs an answer: {summary.unknownQuestions.join(", ")}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void command(session.id, "pause")}
                >
                  Pause
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void command(session.id, "takeover")}
                >
                  Take over
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void command(session.id, "human_done")}
                >
                  Done
                </Button>
                {session.site === "linkedin" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void command(session.id, "assist_done")}
                  >
                    I applied
                  </Button>
                ) : session.status === "review" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void command(session.id, "submit")}
                  >
                    Submit application
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void command(session.id, "stop")}
                >
                  Stop
                </Button>
              </div>
            </article>
          );
        })
      )}
    </Card>
  );
}
