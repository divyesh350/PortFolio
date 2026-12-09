/**
 * @file LiveBrowserDock.tsx
 * @description Inline collapsible & fullscreen-capable Live Browser Dock for `/admin/chat`.
 *              Streams real-time Playwright CDP screencast JPEG frames over `/ws/browser/{id}`,
 *              supports interactive Take Over mouse/keyboard relay, Pause/Resume, Open in My Browser,
 *              Save to Brain, Kill, and closes cleanly on terminal session states without reconnecting.
 *
 * @responsibilities
 * - Auto-open as a 45% desktop right split-pane (with Context tab switch) or mobile modal.
 * - Relay Take Over pointer clicks, wheel events, and keyboard text over WebSocket.
 * - Close WebSocket immediately on terminal states (`failed`, `cancelled`, `idle_expired`, `submitted`, `stopped`, `completed`).
 *
 * @dependencies
 * - lucide-react
 * - @/components/ui/badge, @/components/ui/button, @/components/ui/input
 * - @/lib/cn
 *
 * @usedBy
 * - src/components/admin/chat/CommandChatV9.tsx
 *
 * @author Divyesh
 * @created 2026-12-09
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkPlus,
  ExternalLink,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointerClick,
  PanelRightClose,
  Pause,
  Play,
  Square,
  X,
} from "lucide-react";
import { ApprovalCard } from "@/components/admin/jarvis/ApprovalCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type ApprovalDecidedEvent,
  useApprovalSync,
} from "@/hooks/use-approval-sync";
import { cn } from "@/lib/cn";

export interface BrowserStepLogEntry {
  at?: string;
  message?: string;
}

export interface LiveBrowserSessionView {
  id: string;
  site: string;
  provider: string;
  providerUsed?: string | null;
  mode?: string | null;
  sessionKind?: string | null;
  executionMode?: string | null;
  status: string;
  stage?: string | null;
  errorKind?: string | null;
  sourceUrl?: string | null;
  targetUrl?: string | null;
  liveUrl?: string | null;
  obsidianNotePath?: string | null;
  submitProposalId?: string | null;
  startedAt?: string | null;
  wsPath?: string | null;
  stepLogJson?: BrowserStepLogEntry[] | null;
}

const TERMINAL_SESSION_STATUSES = new Set([
  "failed",
  "cancelled",
  "idle_expired",
  "submitted",
  "stopped",
  "completed",
]);

function formatStatusLabel(status: string): string {
  switch (status) {
    case "queued":
    case "pending":
      return "Connecting";
    case "running":
      return "AI Driving";
    case "paused":
      return "Paused";
    case "takeover":
      return "You Have Control";
    case "review":
    case "waiting_approval":
      return "Waiting for Approval";
    case "idle_expired":
      return "Idle Expired";
    case "failed":
      return "Failed";
    case "cancelled":
    case "stopped":
    case "submitted":
    case "completed":
      return "Ended";
    default:
      return status;
  }
}

interface LiveBrowserDockProps {
  session: LiveBrowserSessionView | null;
  open: boolean;
  onOpen: () => void;
  onCollapse: () => void;
  onSwitchToContext?: () => void;
  onSessionUpdated: (next: LiveBrowserSessionView | null) => void;
}

export function LiveBrowserDock({
  session,
  open,
  onOpen,
  onCollapse,
  onSwitchToContext,
  onSessionUpdated,
}: LiveBrowserDockProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [framesSessionId, setFramesSessionId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [takeoverText, setTakeoverText] = useState("");
  const [actionErrorState, setActionErrorState] = useState<{
    sessionId: string | null;
    message: string;
  } | null>(null);

  const sessionId = session?.id ?? null;
  const hasFrames = Boolean(sessionId && framesSessionId === sessionId);
  const actionError =
    actionErrorState && actionErrorState.sessionId === sessionId
      ? actionErrorState.message
      : null;
  const sessionStatus = session?.status ?? "";
  const isTerminal = session
    ? TERMINAL_SESSION_STATUSES.has(sessionStatus)
    : true;
  const isTakeover = sessionStatus === "takeover";
  const displayUrl = session?.targetUrl || session?.sourceUrl || "";

  const refreshSession = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/jarvis/browser/sessions/${id}`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = (await res.json().catch(() => null)) as {
          session?: LiveBrowserSessionView;
        } | null;
        if (json?.session) {
          onSessionUpdated(json.session);
        }
      } catch {
        // Ignore transient poll errors
      }
    },
    [onSessionUpdated],
  );

  useApprovalSync(
    useCallback(
      (evt: ApprovalDecidedEvent) => {
        if (
          sessionId &&
          (evt.proposalId === session?.submitProposalId ||
            evt.kind?.startsWith("browser_"))
        ) {
          void refreshSession(sessionId);
        }
      },
      [refreshSession, session?.submitProposalId, sessionId],
    ),
  );

  useEffect(() => {
    if (!sessionId || isTerminal) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return undefined;
    }
    if (session?.executionMode === "remote_exec" && session.liveUrl) {
      return undefined;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}${session?.wsPath || `/ws/browser/${sessionId}`}`;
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
            status?: string;
            stage?: string;
            stepLogJson?: BrowserStepLogEntry[];
            session?: LiveBrowserSessionView;
          };
          if (payload.type === "frame" && payload.imageBase64) {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            const img = new window.Image();
            img.onload = () => {
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              setFramesSessionId(sessionId);
            };
            img.src = `data:image/jpeg;base64,${payload.imageBase64}`;
          } else if (payload.type === "status") {
            if (payload.session) {
              onSessionUpdated(payload.session);
              if (TERMINAL_SESSION_STATUSES.has(payload.session.status)) {
                closed = true;
                ws.close();
              }
            } else if (payload.status) {
              if (session) {
                onSessionUpdated({
                  ...session,
                  status: payload.status,
                  stage: payload.stage ?? session.stage,
                  stepLogJson: payload.stepLogJson ?? session.stepLogJson,
                });
              }
              if (TERMINAL_SESSION_STATUSES.has(payload.status)) {
                closed = true;
                ws.close();
              }
            } else {
              void refreshSession(sessionId);
            }
          }
        } catch {
          // Ignore malformed WS packets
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    sessionId,
    isTerminal,
    session?.executionMode,
    session?.liveUrl,
    session?.wsPath,
  ]);

  function sendWsCommand(action: string, input?: Record<string, unknown>) {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action, ...(input ? { input } : {}) }));
    }
  }

  async function sendControl(action: string) {
    if (!session) return;
    setBusyAction(action);
    setActionErrorState(null);
    try {
      const res = await fetch(`/api/jarvis/browser/sessions/${session.id}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json().catch(() => null)) as {
        error?: string;
        detail?: string;
        session?: LiveBrowserSessionView;
      } | null;
      if (!res.ok) {
        setActionErrorState({
          sessionId: session.id,
          message: json?.error || json?.detail || "Browser command failed.",
        });
      } else if (json?.session) {
        onSessionUpdated(json.session);
      } else {
        await refreshSession(session.id);
      }
    } catch (err) {
      setActionErrorState({
        sessionId: session.id,
        message: err instanceof Error ? err.message : "Browser command failed.",
      });
    } finally {
      setBusyAction(null);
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

  function handleOpenExternal() {
    if (!displayUrl || !/^https?:\/\//i.test(displayUrl)) return;
    window.open(displayUrl, "_blank", "noopener,noreferrer");
  }

  if (!session) return null;

  // Mobile floating pill & collapsed state
  if (!open) {
    return (
      <div className="fixed right-4 bottom-20 z-30 lg:static lg:hidden">
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-cd-line-strong bg-cd-surface-2 px-3.5 py-2 font-mono text-xs text-cd-text shadow-lg transition-colors hover:border-cd-text"
        >
          <span
            className={cn(
              "size-2 rounded-full",
              isTerminal ? "bg-cd-faint" : "animate-pulse bg-cd-ok",
            )}
          />
          <span>Live Browser: {session.site} — Tap to Watch</span>
        </button>
      </div>
    );
  }

  const recentSteps = (session.stepLogJson ?? []).slice(-3);

  return (
    <aside
      aria-label="Live Browser Dock"
      className={cn(
        "flex flex-col border-cd-line bg-cd-bg",
        fullscreen
          ? "fixed inset-0 z-50"
          : "fixed inset-0 z-40 lg:static lg:z-auto lg:h-full lg:w-[45%] lg:max-w-2xl lg:shrink-0 lg:border-l",
      )}
    >
      {/* Top Chrome Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-cd-line px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Monitor className="size-3.5 shrink-0 text-cd-text" />
          <span className="truncate font-mono text-xs font-medium text-cd-text">
            {session.site}
          </span>
          <Badge className="border-cd-line bg-cd-surface font-mono text-3xs text-cd-text">
            {formatStatusLabel(session.status)}
          </Badge>
          <Badge className="hidden border-cd-line bg-cd-surface font-mono text-3xs text-cd-muted sm:inline-flex">
            {session.providerUsed ?? session.provider}
          </Badge>
        </div>

        <div className="flex items-center gap-1">
          {onSwitchToContext && !fullscreen ? (
            <div className="hidden items-center rounded-md border border-cd-line bg-cd-surface p-0.5 sm:flex">
              <span className="rounded-sm bg-cd-surface-2 px-2 py-0.5 font-mono text-3xs text-cd-text">
                Browser
              </span>
              <button
                type="button"
                onClick={onSwitchToContext}
                className="cursor-pointer rounded-sm px-2 py-0.5 font-mono text-3xs text-cd-muted hover:text-cd-text"
              >
                Context
              </button>
            </div>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setFullscreen((v) => !v)}
            aria-label={fullscreen ? "Exit fullscreen" : "Expand fullscreen"}
          >
            {fullscreen ? (
              <Minimize2 className="size-3.5" />
            ) : (
              <Maximize2 className="size-3.5" />
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setFullscreen(false);
              onCollapse();
            }}
            aria-label="Collapse browser dock"
          >
            <PanelRightClose className="hidden size-3.5 lg:block" />
            <X className="size-3.5 lg:hidden" />
          </Button>
        </div>
      </div>

      {/* Address Bar & Controls */}
      <div className="space-y-2 border-b border-cd-line bg-cd-surface px-3 py-2">
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={displayUrl}
            aria-label="Live browser URL"
            className="h-7 flex-1 font-mono text-2xs text-cd-muted"
          />
          {displayUrl ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleOpenExternal}
              className="h-7 px-2 font-mono text-2xs"
            >
              <ExternalLink className="size-3" />
              <span className="hidden sm:inline">My Browser</span>
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isTerminal ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() =>
                  void sendControl(
                    session.status === "paused" || isTakeover
                      ? "resume"
                      : "pause",
                  )
                }
                className="h-7 px-2 font-mono text-2xs"
              >
                {session.status === "paused" || isTakeover ? (
                  <>
                    <Play className="size-3" />
                    Resume AI
                  </>
                ) : (
                  <>
                    <Pause className="size-3" />
                    Pause
                  </>
                )}
              </Button>

              <Button
                type="button"
                size="sm"
                variant={isTakeover ? "primary" : "outline"}
                disabled={busyAction !== null}
                onClick={() =>
                  void sendControl(isTakeover ? "human_done" : "takeover")
                }
                className="h-7 px-2 font-mono text-2xs"
              >
                <MousePointerClick className="size-3" />
                {isTakeover ? "Hand Back" : "Take Over"}
              </Button>
            </>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busyAction !== null}
            onClick={() => void sendControl("save_to_obsidian")}
            className="h-7 px-2 font-mono text-2xs"
          >
            <BookmarkPlus className="size-3" />
            Save to Brain
          </Button>

          {!isTerminal ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyAction !== null}
              onClick={() => void sendControl("kill")}
              className="h-7 px-2 font-mono text-2xs text-cd-bad"
            >
              <Square className="size-3" />
              Kill
            </Button>
          ) : null}
        </div>
      </div>

      {/* Live Viewport */}
      <div className="flex flex-1 flex-col justify-between overflow-y-auto p-3">
        <div className="space-y-2">
          {actionError ? (
            <div className="rounded-md border border-cd-bad/40 bg-cd-bad/10 px-3 py-2 font-mono text-2xs text-cd-bad">
              {actionError}
            </div>
          ) : null}

          {session.liveUrl && session.executionMode === "remote_exec" ? (
            <iframe
              title={`Browser session ${session.site}`}
              src={session.liveUrl}
              sandbox="allow-scripts allow-same-origin"
              allow="clipboard-read; clipboard-write"
              className="aspect-video w-full rounded-md border border-cd-line bg-cd-surface"
            />
          ) : (
            <div className="relative overflow-hidden rounded-md border border-cd-line bg-cd-surface">
              <canvas
                ref={canvasRef}
                width={1280}
                height={720}
                onClick={handleCanvasClick}
                onWheel={handleCanvasWheel}
                className={cn(
                  "aspect-video w-full bg-cd-bg object-contain",
                  isTakeover ? "cursor-crosshair" : "cursor-default",
                )}
              />
              {!hasFrames ? (
                <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
                  <p className="font-mono text-2xs text-cd-muted">
                    {isTerminal
                      ? `Session ${formatStatusLabel(session.status).toLowerCase()}${session.errorKind ? ` (${session.errorKind})` : ""}.`
                      : "Waiting for live Docker Chromium screencast..."}
                  </p>
                </div>
              ) : null}
            </div>
          )}

          {isTakeover ? (
            <form
              onSubmit={handleSendTakeoverText}
              className="flex flex-wrap items-center gap-2 rounded-md border border-cd-line-strong bg-cd-surface p-2"
            >
              <span className="font-mono text-3xs text-cd-text uppercase">
                You Have Control:
              </span>
              <Input
                value={takeoverText}
                onChange={(e) => setTakeoverText(e.target.value)}
                placeholder="Click canvas or type text / OTP..."
                className="h-7 flex-1 font-mono text-xs"
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="h-7 font-mono text-2xs"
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
                className="h-7 font-mono text-2xs"
              >
                Enter
              </Button>
            </form>
          ) : null}
        </div>

        {/* Bottom Step Feed & Inline Approval Strip */}
        <div className="mt-3 space-y-2 border-t border-cd-line pt-2.5">
          {recentSteps.length > 0 ? (
            <div className="space-y-1">
              {recentSteps.map((entry, idx) => (
                <p
                  key={`${entry.at ?? idx}`}
                  className="truncate font-mono text-2xs text-cd-muted"
                >
                  · {entry.message}
                </p>
              ))}
            </div>
          ) : null}

          {(session.status === "review" ||
            session.status === "waiting_approval") &&
          session.submitProposalId ? (
            <ApprovalCard
              proposal={{
                id: session.submitProposalId,
                source: "browser",
                kind: "browser_web_action",
                summary: `Approve final submit/action on ${session.site}`,
                payload: {
                  sessionId: session.id,
                  site: session.site,
                  url: displayUrl,
                },
                status: "pending",
                payloadHash: session.submitProposalId,
                resolvedAt: null,
                createdAt: session.startedAt
                  ? new Date(session.startedAt)
                  : new Date(0),
                updatedAt: session.startedAt
                  ? new Date(session.startedAt)
                  : new Date(0),
                expiresAt: session.startedAt
                  ? new Date(session.startedAt)
                  : new Date(0),
              }}
              channel="browser"
              compact
              allowModify={false}
              onDecided={() => void refreshSession(session.id)}
            />
          ) : session.status === "review" ||
            session.status === "waiting_approval" ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cd-line-strong bg-cd-surface-2 p-2.5">
              <span className="font-mono text-2xs text-cd-text">
                Approval required before final submit
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={busyAction !== null}
                  onClick={() => void sendControl("approve_submit")}
                >
                  Approve &amp; Submit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void sendControl("takeover")}
                >
                  Take Over
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
