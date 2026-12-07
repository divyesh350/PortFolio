/**
 * @file BrowserSessionPanel.tsx
 * @description Inline collapsible Live Browser Viewport Card rendered inside `/admin/chat`
 *              and `/admin/career`. Streams real-time Playwright CDP screencast JPEG frames
 *              over authenticated WebSocket (`/ws/browser/{session_id}`) onto `<canvas>`
 *              with interactive Take Over mouse/keyboard controls, live action log pills,
 *              Pause/Resume, Approve Submit, Save to Obsidian, and Kill controls.
 *
 * @author Divyesh
 * @created 2026-12-07
 */

"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetchJson } from "@/lib/http/api-client";

interface StepLogEntry {
  at?: string;
  message?: string;
}

interface BrowserSessionView {
  id: string;
  site: string;
  provider: string;
  providerUsed?: string | null;
  mode?: string | null;
  executionMode?: string | null;
  status: string;
  stage: string | null;
  errorKind: string | null;
  sourceUrl: string | null;
  liveUrl: string | null;
  obsidianNotePath?: string | null;
  lastScreenshotKey: string | null;
  proofKey: string | null;
  wsPath?: string | null;
  stepLogJson?: StepLogEntry[] | null;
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

function LiveScreencastCanvas({
  session,
  onStatusPush,
}: {
  session: BrowserSessionView;
  onStatusPush: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [hasFrames, setHasFrames] = useState(false);
  const [takeoverText, setTakeoverText] = useState("");
  const isTakeover = session.status === "takeover";

  useEffect(() => {
    if (session.executionMode === "remote_exec" && session.liveUrl) {
      return;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}${session.wsPath || `/ws/browser/${session.id}`}`;
    let closed = false;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        if (closed) return;
        try {
          const payload = JSON.parse(String(event.data)) as {
            type?: string;
            imageBase64?: string;
          };
          if (payload.type === "frame" && payload.imageBase64) {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            const img = new window.Image();
            img.onload = () => {
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              setHasFrames(true);
            };
            img.src = `data:image/jpeg;base64,${payload.imageBase64}`;
          } else if (payload.type === "status") {
            onStatusPush();
          }
        } catch {
          /* ignore malformed WS packet */
        }
      };

      return () => {
        closed = true;
        ws.close();
        wsRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, [
    session.id,
    session.wsPath,
    session.executionMode,
    session.liveUrl,
    onStatusPush,
  ]);

  function sendWsCommand(action: string, input?: Record<string, unknown>) {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action, ...(input ? { input } : {}) }));
    }
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!isTakeover) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
    const y = Math.round(
      ((e.clientY - rect.top) / rect.height) * canvas.height,
    );
    sendWsCommand("input", { type: "click", x, y });
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLCanvasElement>) {
    if (!isTakeover) return;
    sendWsCommand("input", {
      type: "wheel",
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
    });
  }

  function handleSendTakeoverText(e: React.FormEvent) {
    e.preventDefault();
    if (!takeoverText.trim()) return;
    sendWsCommand("input", { type: "type", text: takeoverText });
    setTakeoverText("");
  }

  if (session.liveUrl) {
    return (
      <iframe
        title={`Browser session ${session.site}`}
        src={session.liveUrl}
        sandbox="allow-scripts allow-same-origin"
        allow="clipboard-read; clipboard-write"
        className="h-72 w-full rounded-md border border-line bg-bg"
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-md border border-line bg-bg">
        <canvas
          ref={canvasRef}
          width={1280}
          height={720}
          onClick={handleCanvasClick}
          onWheel={handleCanvasWheel}
          className={`aspect-video w-full bg-bg object-contain ${isTakeover ? "cursor-crosshair" : "cursor-default"}`}
        />
        {!hasFrames && (session.lastScreenshotKey || session.proofKey) ? (
          <Image
            alt={`${session.site} proof`}
            src={`/api/jarvis/browser/sessions/${session.id}/screenshot`}
            width={1280}
            height={720}
            unoptimized
            className="absolute inset-0 size-full object-contain"
          />
        ) : !hasFrames ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="font-mono text-2xs text-mute">
              Waiting for live Indian-IP Chromium CDP screencast...
            </p>
          </div>
        ) : null}
      </div>

      {isTakeover && (
        <form
          onSubmit={handleSendTakeoverText}
          className="flex flex-wrap items-center gap-2 rounded-md border border-line-strong bg-surface/60 p-2"
        >
          <span className="font-mono text-3xs tracking-wider text-ink uppercase">
            Take Over Active:
          </span>
          <Input
            value={takeoverText}
            onChange={(e) => setTakeoverText(e.target.value)}
            placeholder="Click canvas or type OTP / text and press Send..."
            className="h-8 flex-1 font-mono text-xs"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            className="h-8 font-mono text-2xs"
          >
            Send Keys
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              sendWsCommand("input", { type: "keypress", key: "Enter" })
            }
            className="h-8 font-mono text-2xs"
          >
            Enter
          </Button>
        </form>
      )}
    </div>
  );
}

export function BrowserSessionPanel() {
  const [sessions, setSessions] = useState<BrowserSessionView[]>([]);
  const [killSwitch, setKillSwitch] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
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
    if (!res.ok) setError(json?.error || json?.detail || "Command failed.");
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
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex cursor-pointer items-center gap-2 text-left"
        >
          {collapsed ? (
            <ChevronRight className="size-4 text-mute" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-4 text-mute" aria-hidden="true" />
          )}
          <div>
            <h2 className="font-display text-sm font-bold tracking-wider text-ink uppercase">
              Live Browser Sessions ({sessions.length})
            </h2>
            <p className="font-mono text-2xs text-mute">
              Local Indian-IP Chromium screencast &amp; human-in-the-loop submit
              gates.
            </p>
          </div>
        </button>

        <Button
          type="button"
          size="sm"
          variant={killSwitch ? "primary" : "outline"}
          onClick={() => void toggleKill()}
        >
          {killSwitch ? "Kill switch on" : "Kill switch off"}
        </Button>
      </div>

      {!collapsed && (
        <>
          {error ? (
            <p className="font-mono text-xs text-danger">{error}</p>
          ) : null}
          {sessions.length === 0 ? (
            <p className="font-mono text-xs text-mute">
              No open browser session.
            </p>
          ) : (
            sessions.map((session) => {
              const summary = session.fieldSummaryJson;
              const logs = (session.stepLogJson ?? []).slice(-6);
              return (
                <article
                  key={session.id}
                  className="space-y-3 rounded-lg border border-line p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-xs text-ink">
                      {session.site} ·{" "}
                      {session.providerUsed ?? session.provider}
                      {session.mode ? ` · ${session.mode}` : ""} ·{" "}
                      {session.status}
                      {session.stage ? ` · ${session.stage}` : ""}
                      {session.errorKind ? ` · ${session.errorKind}` : ""}
                    </p>
                    {session.obsidianNotePath ? (
                      <Badge className="border-line bg-surface font-mono text-3xs text-ink">
                        Saved: {session.obsidianNotePath}
                      </Badge>
                    ) : null}
                  </div>

                  <LiveScreencastCanvas
                    session={session}
                    onStatusPush={() => void reload()}
                  />

                  {logs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {logs.map((entry, idx) => (
                        <span
                          key={`${entry.at ?? idx}`}
                          className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-3xs text-mute"
                        >
                          {entry.message}
                        </span>
                      ))}
                    </div>
                  )}

                  {summary?.unknownQuestions &&
                  summary.unknownQuestions.length > 0 ? (
                    <p className="font-mono text-xs text-ink-soft">
                      Needs an answer: {summary.unknownQuestions.join(", ")}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    {session.status === "paused" ||
                    session.status === "takeover" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void command(session.id, "resume")}
                      >
                        Resume AI
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void command(session.id, "pause")}
                      >
                        Pause AI
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void command(
                          session.id,
                          session.status === "takeover"
                            ? "human_done"
                            : "takeover",
                        )
                      }
                    >
                      {session.status === "takeover"
                        ? "Hand Back"
                        : "Take Over"}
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
                        onClick={() =>
                          void command(session.id, "approve_submit")
                        }
                      >
                        Approve Submit
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void command(session.id, "save_to_obsidian")
                      }
                    >
                      Save to Obsidian
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void command(session.id, "kill")}
                    >
                      Kill
                    </Button>
                  </div>
                </article>
              );
            })
          )}
        </>
      )}
    </Card>
  );
}
