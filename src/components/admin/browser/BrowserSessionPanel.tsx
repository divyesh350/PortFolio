"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { apiFetchJson } from "@/lib/http/api-client";

interface BrowserSessionView {
  id: string;
  site: string;
  provider: string;
  executionMode?: string | null;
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

async function fetchSessionPanelSnapshot(signal?: AbortSignal): Promise<{
  sessions: BrowserSessionView[] | null;
  killSwitch: boolean | null;
}> {
  const [sessionData, usageData] = await Promise.all([
    apiFetchJson<{ sessions: BrowserSessionView[] }>(
      "/api/jarvis/browser/sessions?active=1",
      { signal },
    ).catch(() => null),
    apiFetchJson<{ killSwitch?: boolean }>("/api/admin/browser/usage", {
      signal,
    }).catch(() => null),
  ]);
  return {
    sessions: sessionData ? sessionData.sessions : null,
    killSwitch: usageData ? Boolean(usageData.killSwitch) : null,
  };
}

export function BrowserSessionPanel() {
  const [sessions, setSessions] = useState<BrowserSessionView[]>([]);
  const [killSwitch, setKillSwitch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const snapshot = await fetchSessionPanelSnapshot();
    if (snapshot.sessions !== null) setSessions(snapshot.sessions);
    if (snapshot.killSwitch !== null) setKillSwitch(snapshot.killSwitch);
  }

  const activeCount = sessions.length;

  useEffect(() => {
    const controller = new AbortController();
    const applySnapshot = (snapshot: {
      sessions: BrowserSessionView[] | null;
      killSwitch: boolean | null;
    }) => {
      if (controller.signal.aborted) return;
      if (snapshot.sessions !== null) setSessions(snapshot.sessions);
      if (snapshot.killSwitch !== null) setKillSwitch(snapshot.killSwitch);
    };

    void fetchSessionPanelSnapshot(controller.signal)
      .then(applySnapshot)
      .catch(() => {
        /* ignore aborted or transient polling failures */
      });

    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (activeCount === 0) return;

    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void fetchSessionPanelSnapshot(controller.signal)
        .then((snapshot) => {
          if (controller.signal.aborted) return;
          if (snapshot.sessions !== null) setSessions(snapshot.sessions);
          if (snapshot.killSwitch !== null) setKillSwitch(snapshot.killSwitch);
        })
        .catch(() => {
          /* ignore aborted or transient polling failures */
        });
    }, 4000);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeCount]);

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
    <Card className="space-y-3 border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-sm font-bold tracking-wider text-ink uppercase">
            Browser sessions
          </h2>
          <p className="font-mono text-2xs text-mute">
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
      {error ? <p className="font-mono text-xs text-red">{error}</p> : null}
      {sessions.length === 0 ? (
        <p className="font-mono text-xs text-mute">No open browser session.</p>
      ) : (
        sessions.map((session) => {
          const summary = session.fieldSummaryJson;
          return (
            <article
              key={session.id}
              className="space-y-2 rounded-lg border border-line p-3"
            >
              <p className="font-mono text-xs text-ink">
                {session.site} · {session.provider}
                {session.executionMode
                  ? ` (${session.executionMode})`
                  : ""} · {session.status}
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
                <p className="font-mono text-2xs text-mute">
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
