"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApprovalCard } from "@/components/admin/jarvis/ApprovalCard";
import {
  useApprovalSync,
  type ApprovalDecidedEvent,
} from "@/hooks/use-approval-sync";
import { cn } from "@/lib/cn";
import type {
  LiveBrowserSessionView,
  BrowserStepLogEntry,
} from "@/components/admin/browser/LiveBrowserDock";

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

interface LiveBrowserViewV10Props {
  session: LiveBrowserSessionView;
  onCollapse: () => void;
  onSwitchToContext: () => void;
  onSessionUpdated: (next: LiveBrowserSessionView | null) => void;
}

export function LiveBrowserViewV10({
  session,
  onCollapse,
  onSwitchToContext,
  onSessionUpdated,
}: LiveBrowserViewV10Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef(session);
  useLayoutEffect(() => {
    sessionRef.current = session;
  }, [session]);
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
        const currentSession = sessionRef.current;
        if (
          sessionId &&
          (evt.proposalId === currentSession?.submitProposalId ||
            evt.kind?.startsWith("browser_"))
        ) {
          void refreshSession(sessionId);
        }
      },
      [refreshSession, sessionId],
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
  }, [sessionId, isTerminal, session, onSessionUpdated, refreshSession]);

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

  const recentSteps = (session.stepLogJson ?? []).slice(-3);

  return (
    <div
      className={cn(
        "flex h-full flex-col",
        fullscreen ? "fixed inset-0 z-50" : "",
      )}
      style={{
        background: "var(--chat-bg)",
        borderLeft: fullscreen ? "none" : "1px solid var(--chat-line)",
        width: fullscreen ? "100%" : "min(46%, 640px)",
      }}
    >
      {/* Top Chrome Bar */}
      <div
        className="flex items-center justify-between gap-2 border-b px-3 py-2.5"
        style={{ borderColor: "var(--chat-line)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Monitor
            className="size-3.5 shrink-0"
            style={{ color: "var(--chat-fg)" }}
          />
          <span
            className="truncate"
            style={{
              font: "500 12px ui-monospace, Menlo, monospace",
              color: "var(--chat-fg)",
            }}
          >
            {session.site}
          </span>
          <Badge className="font-mono text-[10.5px]" tone="default">
            {formatStatusLabel(session.status)}
          </Badge>
          <Badge
            className="hidden font-mono text-[10.5px] sm:inline-flex"
            tone="muted"
          >
            {session.providerUsed ?? session.provider}
          </Badge>
        </div>

        <div className="flex items-center gap-1">
          {!fullscreen ? (
            <div
              className="hidden items-center rounded-sm border p-0.5 sm:flex"
              style={{
                borderColor: "var(--chat-line)",
                background: "var(--chat-pan)",
              }}
            >
              <span
                className="rounded-sm px-2 py-0.5"
                style={{
                  font: "10.5px ui-monospace, Menlo, monospace",
                  background: "var(--chat-sub)",
                  color: "var(--chat-fg)",
                }}
              >
                Browser
              </span>
              <button
                type="button"
                onClick={onSwitchToContext}
                className="cursor-pointer rounded-sm px-2 py-0.5 transition-colors"
                style={{
                  font: "10.5px ui-monospace, Menlo, monospace",
                  color: "var(--chat-mut)",
                }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.color = "var(--chat-fg)")
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.color = "var(--chat-mut)")
                }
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
            style={{ height: "28px" }}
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
            style={{ height: "28px" }}
          >
            <PanelRightClose className="hidden size-3.5 lg:block" />
            <X className="size-3.5 lg:hidden" />
          </Button>
        </div>
      </div>

      {/* Address Bar & Controls */}
      <div
        className="space-y-2 border-b px-3 py-2"
        style={{
          borderColor: "var(--chat-line)",
          background: "var(--chat-pan)",
        }}
      >
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={displayUrl}
            aria-label="Live browser URL"
            className="h-7 flex-1"
            style={{
              font: "12px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
              background: "var(--chat-pan)",
            }}
          />
          {displayUrl ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleOpenExternal}
              className="h-7 px-2"
              style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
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
                className="h-7 px-2"
                style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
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
                className="h-7 px-2"
                style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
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
            className="h-7 px-2"
            style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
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
              className="h-7 px-2"
              style={{
                font: "10.5px ui-monospace, Menlo, monospace",
                color: "var(--chat-fg)",
                borderColor: "currentColor",
              }}
            >
              <Square className="size-3" />
              Kill
            </Button>
          ) : null}
        </div>
      </div>

      {/* Live Viewport */}
      <div className="flex flex-1 flex-col justify-between space-y-3 overflow-y-auto p-3">
        <div className="space-y-2">
          {actionError ? (
            <div
              className="rounded-sm border p-2"
              style={{
                font: "10.5px ui-monospace, Menlo, monospace",
                borderColor: "var(--chat-fg)",
                background: "rgba(248, 113, 113, 0.1)",
                color: "var(--chat-fg)",
              }}
            >
              {actionError}
            </div>
          ) : null}

          {session.liveUrl && session.executionMode === "remote_exec" ? (
            <iframe
              title={`Browser session ${session.site}`}
              src={session.liveUrl}
              sandbox="allow-scripts allow-same-origin"
              allow="clipboard-read; clipboard-write"
              className="aspect-video w-full rounded-sm border"
              style={{
                borderColor: "var(--chat-line)",
                background: "var(--chat-pan)",
              }}
            />
          ) : (
            <div
              className="relative overflow-hidden rounded-sm border"
              style={{
                borderColor: "var(--chat-line)",
                background: "var(--chat-pan)",
              }}
            >
              <canvas
                ref={canvasRef}
                width={1280}
                height={720}
                onClick={handleCanvasClick}
                onWheel={handleCanvasWheel}
                className="aspect-video w-full"
                style={{
                  background: "var(--chat-bg)",
                  cursor: isTakeover ? "crosshair" : "default",
                }}
              />
              {!hasFrames ? (
                <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
                  <p
                    style={{
                      font: "10.5px ui-monospace, Menlo, monospace",
                      color: "var(--chat-mut)",
                    }}
                  >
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
              className="flex flex-wrap items-center gap-2 rounded-sm border p-2"
              style={{
                borderColor: "var(--chat-fg)",
                background: "var(--chat-pan)",
              }}
            >
              <span
                style={{
                  font: "10.5px ui-monospace, Menlo, monospace",
                  textTransform: "uppercase",
                  color: "var(--chat-fg)",
                }}
              >
                You Have Control:
              </span>
              <Input
                value={takeoverText}
                onChange={(e) => setTakeoverText(e.target.value)}
                placeholder="Click canvas or type text / OTP..."
                className="h-7 flex-1"
                style={{ font: "11px ui-monospace, Menlo, monospace" }}
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="h-7"
                style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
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
                className="h-7"
                style={{ font: "10.5px ui-monospace, Menlo, monospace" }}
              >
                Enter
              </Button>
            </form>
          ) : null}
        </div>

        {/* Bottom Step Feed & Inline Approval Strip */}
        <div
          className="mt-3 space-y-2 border-t pt-2.5"
          style={{ borderColor: "var(--chat-line)" }}
        >
          {recentSteps.length > 0 ? (
            <div className="space-y-1">
              {recentSteps.map((entry, idx) => (
                <p
                  key={`${entry.at ?? idx}`}
                  className="truncate"
                  style={{
                    font: "10.5px ui-monospace, Menlo, monospace",
                    color: "var(--chat-mut)",
                  }}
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
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg p-2.5"
              style={{
                border: "1px solid var(--chat-fg)",
                background: "var(--chat-sub)",
              }}
            >
              <span
                style={{
                  font: "10.5px ui-monospace, Menlo, monospace",
                  color: "var(--chat-fg)",
                }}
              >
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
    </div>
  );
}
