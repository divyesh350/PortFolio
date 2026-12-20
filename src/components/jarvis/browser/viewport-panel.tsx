import { useStore } from "zustand";
import { LiveBrowser } from "@/components/jarvis/live-browser";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  Globe,
  Hand,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Save,
  Square,
} from "lucide-react";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function ViewportPanel({
  setDesktopSidebarOpen,
  setMobileDrawerOpen,
  desktopSidebarOpen,
  mobileDrawerOpen,
  activeSessionId,
  statusTone,
  liveStatus,
  videoSession,
  sendControl,
  livePageSessionId,
  reloadLivePage,
  cookieActionBusy,
  handleCaptureCookies,
  review,
  resolved,
  deciding,
  decideApplication,
  setVideoSession,
  frameStore,
  imgRef,
  handleCanvasClick,
  liveSteps,
}: BrowserWorkspace) {
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-mono text-3xs text-cd-muted uppercase">
            <button
              type="button"
              onClick={() => {
                setDesktopSidebarOpen(true);
                setMobileDrawerOpen(true);
              }}
              aria-label="Open browser chats sidebar"
              className={cn(
                "rounded-lg border border-cd-line bg-cd-bg p-1 text-cd-text hover:border-cd-text",
                desktopSidebarOpen ? "md:hidden" : "inline-flex",
                mobileDrawerOpen && "max-md:hidden",
              )}
            >
              <PanelLeftOpen className="size-3.5" aria-hidden="true" />
            </button>
            <span title={activeSessionId ?? undefined}>
              {activeSessionId
                ? "Session " + activeSessionId.slice(0, 8)
                : "Live preview"}
            </span>
            <Badge dot tone={statusTone(liveStatus)}>
              {liveStatus}
            </Badge>
          </div>
          <div
            className={cn(
              "flex flex-wrap gap-1.5",
              !activeSessionId && "hidden",
            )}
          >
            {activeSessionId && videoSession !== activeSessionId ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void sendControl("browser_act", {
                    act: "snapshot",
                    waitForAck: true,
                  })
                }
                title="Refresh live screenshot"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              disabled={!activeSessionId}
              onClick={() => void sendControl("takeover")}
            >
              <Hand className="size-3" aria-hidden="true" />
              <span>Take Over</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!activeSessionId}
              onClick={() => void sendControl("resume")}
            >
              <Play className="size-3" aria-hidden="true" />
              <span>Resume</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!livePageSessionId}
              onClick={() => void reloadLivePage()}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              <span>Reload Page</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!livePageSessionId || cookieActionBusy}
              onClick={() => void handleCaptureCookies()}
            >
              <Save className="size-3" aria-hidden="true" />
              <span>Save session</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!activeSessionId}
              onClick={() => void sendControl("kill")}
            >
              <Square className="size-3" aria-hidden="true" />
              <span>Stop</span>
            </Button>
          </div>
        </div>

        {review &&
          review.sessionId === activeSessionId &&
          review.id !== resolved && (
            <section className="space-y-2 rounded-xl border border-cd-line p-4 text-sm">
              <strong>
                {review.id ? "Review application" : "Manual review needed"}
              </strong>
              <p className="text-xs break-all text-cd-muted">{review.site}</p>
              {Object.entries(review.answers).map(([key, value]) => (
                <div key={key} className="wrap-break-word">
                  <span className="text-cd-muted">{key} · </span>
                  {value}
                </div>
              ))}
              {review.missing.length > 0 && (
                <p>
                  Complete these fields manually · {review.missing.join(", ")}
                </p>
              )}
              {review.id ? (
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    disabled={deciding}
                    onClick={() => void decideApplication("approve")}
                  >
                    Approve submission
                  </Button>
                  <Button
                    variant="outline"
                    disabled={deciding}
                    onClick={() => void decideApplication("reject")}
                  >
                    Reject
                  </Button>
                </div>
              ) : (
                <p>
                  Use Take Over to continue. JARVIS will leave submission to
                  you.
                </p>
              )}
            </section>
          )}
        <LiveBrowser
          key={activeSessionId ?? "idle"}
          session={livePageSessionId}
          onLive={setVideoSession}
          onPoint={(x, y) =>
            void sendControl("input", {
              input: { type: "click", x, y },
            })
          }
          onInput={(input) =>
            void sendControl("input", {
              input,
            })
          }
        >
          <LiveFrame
            {...{ frameStore, imgRef, handleCanvasClick, activeSessionId }}
          />
        </LiveBrowser>

        <div className="border-t border-cd-line pt-3">
          <div className="mb-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Live Step Log ({liveSteps.length})
          </div>
          <div className="max-h-28 space-y-1 overflow-y-auto font-mono text-2xs">
            {liveSteps.length === 0 ? (
              <p className="text-cd-faint">No steps recorded yet.</p>
            ) : (
              liveSteps.map((st, idx) => (
                <div
                  key={idx}
                  className="rounded-md border border-cd-line bg-cd-bg/60 px-2.5 py-1 text-cd-text"
                >
                  {st.message}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function LiveFrame({
  frameStore,
  imgRef,
  handleCanvasClick,
  activeSessionId,
}: Pick<
  BrowserWorkspace,
  "frameStore" | "imgRef" | "handleCanvasClick" | "activeSessionId"
>) {
  const liveFrameB64 = useStore(frameStore, (state) => state.image);
  return (
    <>
      {" "}
      {liveFrameB64 ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={`data:image/jpeg;base64,${liveFrameB64}`}
          alt="Live browser CDP stream"
          onClick={handleCanvasClick}
          className="size-full cursor-crosshair object-contain"
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center p-6 text-center font-mono text-xs text-cd-muted">
          <Globe className="mb-2 size-6 text-cd-faint" />
          <span>
            {activeSessionId
              ? "Waiting for first live frame from browser…"
              : "Your live session will appear here."}
          </span>
        </div>
      )}
    </>
  );
}
