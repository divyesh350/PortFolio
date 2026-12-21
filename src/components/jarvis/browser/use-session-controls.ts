import type { useBrowserData } from "./use-browser-data";
import type { useBrowserState } from "./use-browser-state";
import type { useLiveSession } from "./use-live-session";
export function useSessionControls({
  activeSessionId,
  setLiveStatus,
  setActiveSessionId,
  setLiveFrameB64,
  setLiveSteps,
  fetchData,
  review,
  deciding,
  setDeciding,
  setResolved,
  setNotice,
  imgRef,
}: Pick<
  ReturnType<typeof useBrowserState>,
  "activeSessionId" | "setActiveSessionId" | "setNotice"
> &
  Pick<
    ReturnType<typeof useLiveSession>,
    | "setLiveStatus"
    | "setLiveFrameB64"
    | "setLiveSteps"
    | "review"
    | "deciding"
    | "setDeciding"
    | "setResolved"
    | "imgRef"
  > &
  Pick<ReturnType<typeof useBrowserData>, "fetchData">) {
  const sendControl = async (
    action: string,
    extra: Record<string, unknown> = {},
    targetSessionId?: string,
  ) => {
    const sid = targetSessionId ?? activeSessionId;
    if (!sid) return;
    await fetch(`/api/browser/sessions/${sid}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    if ((action === "kill" || action === "stop") && sid === activeSessionId) {
      setLiveStatus("stopped");
      setActiveSessionId(null);
      setLiveFrameB64(null);
      setLiveSteps([]);
    }
    if (action !== "input") {
      await fetchData();
    }
  };

  async function decideApplication(action: "approve" | "reject") {
    if (!review?.id || review.sessionId !== activeSessionId || deciding) return;
    setDeciding(true);
    try {
      const res = await fetch(
        "/api/jarvis/proposals/" + encodeURIComponent(review.id) + "/decide",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      if (!res.ok) throw new Error();
      setResolved(review.id);
      setNotice({
        tone: "ok",
        text:
          action === "reject"
            ? "Application rejected."
            : "Approved. Wait for submission confirmation in the activity log.",
      });
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm the decision. Check session status before retrying.",
      });
    } finally {
      setDeciding(false);
    }
  }

  const handleDeleteSession = async (sessionId: string) => {
    const res = await fetch(`/api/browser/sessions/${sessionId}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setLiveStatus("idle");
        setLiveFrameB64(null);
        setLiveSteps([]);
      }
      await fetchData();
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!imgRef.current || !activeSessionId) return;
    const rect = imgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 1280;
    const y = ((e.clientY - rect.top) / rect.height) * 720;
    void sendControl("input", { input: { type: "click", x, y } });
  };
  return {
    sendControl,
    decideApplication,
    handleCanvasClick,
    handleDeleteSession,
  };
}
